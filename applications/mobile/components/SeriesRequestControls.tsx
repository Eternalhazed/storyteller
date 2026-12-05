import { skipToken } from "@reduxjs/toolkit/query"
import { useState } from "react"
import { View } from "react-native"

import {
  type SeriesAutomation,
  type SeriesBatchResponse,
} from "@storyteller/web/src/catalog/seriesSummaryTypes"

import { type ReaderAccount } from "@/database/accounts"
import { useRequestConfig } from "@/hooks/useBookRequests"
import { requestErrorCode, requestErrorMessage } from "@/store/requestErrors"
import { serverApi } from "@/store/serverApi"
import { SERIES_SKIP_LABEL, describeSeriesBatch } from "@/store/seriesRequests"
import { type UUID } from "@/uuid"

import { RequestShelfChoices } from "./RequestShelfChoices"
import { Button } from "./ui/button"
import { Switch } from "./ui/switch"
import { Text } from "./ui/text"

const AUTOMATION_OPTIONS = [
  {
    key: "keepNextReady",
    label: "Keep the next book ready",
    description:
      "When you start a book, request the next one if it isn’t on your shelf.",
  },
  {
    key: "getNewReleases",
    label: "Get new releases automatically",
    description: "Request announced books when they come out.",
  },
] as const

export function SeriesRequestControls({
  account,
  positions,
  catalogCurrent,
  checkingCatalog,
}: {
  account: (ReaderAccount & { seriesUuid: UUID }) | null
  positions: number[]
  catalogCurrent: boolean
  checkingCatalog: boolean
}) {
  const {
    config,
    isFetching: checkingConfig,
    refetch: refreshConfig,
  } = useRequestConfig(account?.serverUuid)
  const enabled = config?.enabled === true
  const {
    currentData: automation,
    isError: automationError,
    isFetching: checkingAutomation,
  } = serverApi.useGetSeriesAutomationQuery(
    account && enabled ? account : skipToken,
    { refetchOnMountOrArgChange: true },
  )
  const [update, { isLoading: saving }] =
    serverApi.useUpdateSeriesAutomationMutation()
  const [request, { isLoading: requesting, data: result }] =
    serverApi.useRequestSeriesMutation()
  const [batchError, setBatchError] = useState<string | null>(null)
  const [setShelf, { isLoading: savingShelf }] =
    serverApi.useUpdateRequestConfigMutation()
  const [saveError, setSaveError] = useState<string | null>(null)

  const [chooseShelf, setChooseShelf] = useState(false)
  const needsShelf = enabled && (chooseShelf || !config.collection)

  async function saveShelf(collection: UUID) {
    if (!account) return
    setBatchError(null)
    try {
      await setShelf({ serverUuid: account.serverUuid, collection }).unwrap()
      setChooseShelf(false)
    } catch (cause) {
      setBatchError(
        requestErrorMessage(cause, "Could not save your shelf. Try again."),
      )
      if (requestErrorCode(cause) === "invalid-collection") void refreshConfig()
    }
  }
  async function requestMissing() {
    if (!account || disabledReason || requesting) return
    setBatchError(null)
    try {
      await request({ ...account, positions }).unwrap()
    } catch (cause) {
      setBatchError(
        requestErrorMessage(
          cause,
          "Could not request the remaining books. Check your requests before trying again.",
        ),
      )
      if (requestErrorCode(cause) === "no-collection") {
        setChooseShelf(true)
        void refreshConfig()
      }
    }
  }

  async function save(key: keyof SeriesAutomation, checked: boolean) {
    if (!account || saving) return
    setSaveError(null)
    try {
      await update({ ...account, settings: { [key]: checked } }).unwrap()
    } catch (cause) {
      setSaveError(
        requestErrorMessage(
          cause,
          "Could not save series automation. Try again.",
        ),
      )
    }
  }

  const disabledReason = checkingConfig
    ? "Checking request settings…"
    : !enabled || !account
      ? "Book requests are off on this server."
      : needsShelf
        ? "Choose a shelf before requesting books."
        : !positions.length
          ? "Every released book is on your shelf or requested."
          : checkingCatalog
            ? "Checking which books are missing…"
            : !catalogCurrent
              ? "Reopen this series to check which books are missing."
              : null
  return (
    <View className="gap-3">
      <View className="items-start gap-1">
        {(positions.length > 0 || requesting) && (
          <Button
            size="flex"
            disabled={requesting || disabledReason !== null}
            onPress={requestMissing}
          >
            <Text>
              {requesting
                ? "Requesting books…"
                : `Get all ${positions.length} missing`}
            </Text>
          </Button>
        )}
        {disabledReason && (
          <Text className="text-muted-foreground text-sm">
            {disabledReason}
          </Text>
        )}
      </View>
      {batchError && <ControlError>{batchError}</ControlError>}
      {result && <BatchResults result={result} />}
      {needsShelf && (
        <RequestShelfChoices
          collections={config.collections}
          disabled={savingShelf || checkingConfig}
          saving={savingShelf}
          onChoose={(collection) => void saveShelf(collection)}
        />
      )}
      {AUTOMATION_OPTIONS.map(({ key, label, description }) => (
        <View key={key} className="flex-row items-center justify-between gap-4">
          <View className="flex-1 gap-1">
            <Text>{label}</Text>
            <Text className="text-muted-foreground text-sm">{description}</Text>
          </View>
          <Switch
            accessibilityLabel={label}
            checked={automation?.[key] ?? false}
            disabled={
              !enabled ||
              needsShelf ||
              !automation ||
              checkingAutomation ||
              saving
            }
            onCheckedChange={(checked) => void save(key, checked)}
          />
        </View>
      ))}
      {(saveError || automationError) && (
        <ControlError>
          {saveError ?? "Could not load series automation."}
        </ControlError>
      )}
    </View>
  )
}

function ControlError({ children }: { children: string }) {
  return (
    <Text className="text-destructive text-sm" accessibilityLiveRegion="polite">
      {children}
    </Text>
  )
}

function BatchResults({ result }: { result: SeriesBatchResponse }) {
  const { started, waiting, pick } = describeSeriesBatch(result)
  return (
    <View className="gap-2" accessibilityLiveRegion="polite">
      <Text className="font-semibold">
        {result.requests.length ? "Series requests" : "No new requests"}
      </Text>
      <BatchResultGroup label="Started" items={started} />
      <BatchResultGroup label="Waiting for a download slot" items={waiting} />
      <BatchResultGroup label="Needs your pick" items={pick} />
      <BatchResultGroup
        label="Skipped"
        items={result.skipped.map(
          ({ title, reason }) => `${title} · ${SERIES_SKIP_LABEL[reason]}`,
        )}
      />
    </View>
  )
}

function BatchResultGroup({
  label,
  items,
}: {
  label: string
  items: string[]
}) {
  if (!items.length) return null
  return (
    <Text className="text-muted-foreground text-sm">
      {label}: {items.join(", ")}
    </Text>
  )
}
