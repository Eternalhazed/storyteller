import { skipToken } from "@reduxjs/toolkit/query"
import {
  type ChosenWork,
  type Release,
  type RequestFormat,
} from "@storyteller/web/src/requests/types"
import {
  type RankedRelease,
  type ReleaseFlag,
} from "@storyteller/web/src/requests/ranking"
import { type LibraryCopy } from "@storyteller/web/src/requests/library"
import { Stack, useLocalSearchParams, useRouter } from "expo-router"
import { useEffect, useEffectEvent, useRef, useState } from "react"
import { Pressable, View } from "react-native"

import {
  OtherRequestAccount,
  RequestError,
  RequestPage,
} from "@/components/RequestPage"
import { RequestShelfChoices } from "@/components/RequestShelfChoices"
import { OpenRequestedBook } from "@/components/RequestSummary"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Text } from "@/components/ui/text"
import { useRequestConfig, useRequestServer } from "@/hooks/useBookRequests"
import { cn } from "@/lib/utils"
import { useAppDispatch } from "@/store/appState"
import {
  canPickRequestRelease,
  REQUEST_FORMAT_LABEL,
  formatAvailability,
} from "@/store/requestCard"
import {
  editionGroups,
  editionLabels,
  narratorGroups,
  narratorLabel,
  NO_EDITION,
  otherLanguage,
  showsOwnTitle,
  type ReleaseGroup,
} from "@/store/releaseGroups"
import {
  requestErrorCode,
  requestErrorMessage,
  requestErrorStatus,
} from "@/store/requestErrors"
import {
  parsePickerTarget,
  requestDetailHref,
  type RequestPickerParams,
  type RequestPickerTarget,
} from "@/store/requestNavigation"
import {
  type RequestConfig,
  type RequestSearchResult,
  serverApi,
} from "@/store/serverApi"
import { type UUID } from "@/uuid"

const FORMATS = ["ebook", "audio"] as const
const FLAG_LABEL: Record<ReleaseFlag, string> = {
  abridged: "Abridged",
  dramatized: "Dramatized",
  pack: "Multi-book pack",
  "from-collection": "One book from a collection",
  "few-seeders": "Few people sharing",
  "narrator-unverified": "Narrator not verified",
  "title-differs": "Different title",
  "author-differs": "Different author",
  converted: "Converted from Kindle format",
}

type Picks = Record<RequestFormat, RankedRelease | null>
const NO_PICKS: Picks = { ebook: null, audio: null }
const NO_ONE_SHARING = "No one is sharing this version right now. Pick another."

function pickerErrorMessage(cause: unknown, fallback: string) {
  switch (requestErrorCode(cause)) {
    case "no-seeders-ebook":
    case "no-seeders-audio":
      return NO_ONE_SHARING
    case "no-collection":
    case "no-book":
    case "empty":
    case "kind":
    case "excluded-ebook":
    case "excluded-audio":
    case "not-found":
    case "not-choosing":
    case "other-account":
    case "disabled":
      if (cause && typeof cause === "object" && "data" in cause) {
        const { data } = cause
        if (
          data &&
          typeof data === "object" &&
          "message" in data &&
          typeof data.message === "string" &&
          data.message.trim()
        ) {
          return data.message
        }
      }
      break
  }
  return requestErrorMessage(cause, fallback)
}

function fileTypes(release: Release) {
  return (
    release.facts.fileTypes?.value.join(", ").toUpperCase() ||
    "File type unknown"
  )
}

function narratorSummary(release: Release) {
  return narratorLabel(release.facts.narrators?.value ?? [])
}

/** Null when unknown: rows list only what they know. */
function lengthLabel(seconds: number | undefined) {
  if (seconds === undefined) return null
  if (seconds > 0 && seconds < 60) return "<1 m"
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  return hours ? `${hours} h ${minutes % 60} m` : `${minutes} m`
}

function sizeLabel(bytes: number | null) {
  if (bytes === null) return null
  if (bytes < 1_000) return `${bytes} B`
  if (bytes < 1_000_000) return `${Math.round(bytes / 1_000)} KB`
  if (bytes < 1_000_000_000) return `${Math.round(bytes / 1_000_000)} MB`
  return `${(bytes / 1_000_000_000).toFixed(1)} GB`
}

/** What a pick downloads: the book's own files when it comes from a collection. */
function downloadSize(release: RankedRelease) {
  return release.selection
    ? release.selection.reduce((sum, file) => sum + file.size, 0)
    : release.size
}

function usableCopy(copies: LibraryCopy[] | undefined) {
  return (
    copies?.find((copy) => copy.ebook && copy.audiobook) ??
    copies?.find((copy) => copy.ebook || copy.audiobook)
  )
}

function releaseSummary(
  format: RequestFormat,
  release: RankedRelease | null,
  work: ChosenWork,
) {
  if (!release) return "None"
  const language = otherLanguage(release, work)
  if (format === "ebook") {
    return [
      fileTypes(release),
      ...editionLabels(release.title),
      ...(language ? [language] : []),
    ].join(", ")
  }
  const abridged = release.facts.abridged?.value
  return [
    narratorSummary(release),
    abridged === undefined
      ? "Abridgment unknown"
      : abridged
        ? "abridged"
        : "unabridged",
    lengthLabel(release.facts.durationSeconds?.value),
    language,
  ]
    .filter(Boolean)
    .join(", ")
}

function releaseKey({
  source,
  id,
  kind,
}: Pick<Release, "source" | "id" | "kind">) {
  return JSON.stringify([kind, source, id])
}

function sameRelease(left: Release | null, right: Release | null) {
  return (
    left?.source === right?.source &&
    left?.id === right?.id &&
    left?.kind === right?.kind
  )
}

function releaseRef(release: RankedRelease | null) {
  if (!release) return null
  const { source, id, kind } = release
  return { source, id, kind }
}

/** Versions shown per group before "Show more", besides the chosen one. */
const GROUP_PREVIEW = 2
const NARRATOR_CHIP_LIMIT = 5
const GROUP_CHIP = "border-border max-w-full rounded-full border px-3 py-1.5"

function narratorChipPreview(
  groups: ReleaseGroup[],
  filter: string | null,
  selected: RankedRelease | null,
) {
  const visible = groups.slice(0, NARRATOR_CHIP_LIMIT)
  const pinned = (group: ReleaseGroup) =>
    group.key === filter ||
    (selected !== null &&
      group.releases.some((release) => sameRelease(release, selected)))
  for (let i = NARRATOR_CHIP_LIMIT; i < groups.length; i++) {
    const group = groups[i]!
    if (pinned(group)) {
      visible.splice(
        visible.findLastIndex((item) => !pinned(item)),
        1,
      )
      visible.push(group)
    }
  }
  return visible
}

function ReleaseRow({
  format,
  release,
  work,
  checked,
  recommended,
  disabled,
  choose,
}: {
  format: RequestFormat
  release: RankedRelease
  work: ChosenWork
  checked: boolean
  recommended: boolean
  disabled: boolean
  choose: (release: RankedRelease) => void
}) {
  const unavailable = disabled || release.excluded !== null
  const ownTitle = showsOwnTitle(release, work)
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked, disabled: unavailable }}
      disabled={unavailable}
      onPress={() => choose(release)}
      className={cn(
        "border-border gap-1 rounded-md border p-3",
        checked && "border-primary bg-primary/5",
        release.excluded && "bg-muted",
      )}
    >
      {ownTitle && <Text>{release.title}</Text>}
      <Text
        className={cn(
          ownTitle ? "text-muted-foreground text-sm" : "font-semibold",
        )}
      >
        {[
          fileTypes(release),
          format === "audio"
            ? lengthLabel(release.facts.durationSeconds?.value)
            : null,
          sizeLabel(downloadSize(release)),
          `${release.seeders} ${release.seeders === 1 ? "person" : "people"} sharing`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </Text>
      {(recommended || release.flags.length > 0) && (
        <View className="flex-row flex-wrap gap-1">
          {recommended && (
            <Text className="bg-primary/15 text-primary rounded-full px-2 py-1 text-xs">
              Recommended
            </Text>
          )}
          {release.flags.map((flag) => (
            <Text
              key={flag}
              className="bg-secondary rounded-full px-2 py-1 text-xs"
            >
              {FLAG_LABEL[flag]}
            </Text>
          ))}
        </View>
      )}
      {release.excluded && (
        <Text className="text-muted-foreground text-sm">
          Unavailable: {release.excluded}
        </Text>
      )}
    </Pressable>
  )
}

function ReleaseOptions({
  format,
  work,
  releases,
  selected,
  recommended,
  choose,
  allowNone,
  disabled,
}: {
  format: RequestFormat
  work: ChosenWork
  releases: RankedRelease[]
  selected: RankedRelease | null
  recommended: RankedRelease | null
  choose: (release: RankedRelease | null) => void
  allowNone: boolean
  disabled: boolean
}) {
  const [only, setOnly] = useState<string | null>(null)
  const [opened, setOpened] = useState<string[]>([])
  const [showAllNarrators, setShowAllNarrators] = useState(false)
  const groups =
    format === "audio"
      ? narratorGroups(releases, work)
      : editionGroups(releases, work)
  if (format === "audio" && recommended) {
    const index = groups.findIndex((group) =>
      group.releases.some((release) => sameRelease(release, recommended)),
    )
    if (index > 0) groups.unshift(...groups.splice(index, 1))
  }
  const hasMoreNarrators =
    format === "audio" && groups.length > NARRATOR_CHIP_LIMIT
  const chipGroups =
    hasMoreNarrators && !showAllNarrators
      ? narratorChipPreview(groups, only, selected)
      : groups
  const several = groups.length > 1
  // A lone ebook group without an edition or language says nothing.
  const headed =
    several ||
    format === "audio" ||
    (!!groups[0] && (groups[0].label !== NO_EDITION || !!groups[0].language))
  const shown = only ? groups.filter((group) => group.key === only) : groups
  const kind = format === "audio" ? "Narrators" : "Editions"
  return (
    <View className="gap-3">
      {several && (
        <View className="gap-1">
          <Text className="text-muted-foreground text-sm">{kind}</Text>
          <View className="flex-row flex-wrap gap-2">
            {chipGroups.map((group) => {
              const active = only === group.key
              const label = [
                group.label,
                group.language,
                String(group.releases.length),
              ]
                .filter(Boolean)
                .join(" · ")
              return (
                <Pressable
                  key={group.key}
                  accessibilityRole="button"
                  accessibilityLabel={`${group.label}${group.language ? `, ${group.language}` : ""}, ${group.releases.length} ${group.releases.length === 1 ? "version" : "versions"}`}
                  accessibilityState={{ selected: active, disabled }}
                  disabled={disabled}
                  onPress={() => {
                    setOnly(active ? null : group.key)
                    setShowAllNarrators(false)
                  }}
                  className={cn(
                    GROUP_CHIP,
                    active && "border-primary bg-primary/10",
                  )}
                >
                  <Text className="text-sm" numberOfLines={1}>
                    {label}
                  </Text>
                </Pressable>
              )
            })}
            {hasMoreNarrators && (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: showAllNarrators, disabled }}
                disabled={disabled}
                onPress={() => setShowAllNarrators(!showAllNarrators)}
                className={GROUP_CHIP}
              >
                <Text className="text-primary text-sm">
                  {showAllNarrators
                    ? "Fewer narrators"
                    : `More narrators (${groups.length - chipGroups.length})`}
                </Text>
              </Pressable>
            )}
          </View>
        </View>
      )}
      <View
        className="gap-3"
        accessibilityRole="radiogroup"
        accessibilityLabel={`${REQUEST_FORMAT_LABEL[format]} versions`}
      >
        {allowNone && (
          <Pressable
            accessibilityRole="radio"
            accessibilityState={{ checked: selected === null, disabled }}
            disabled={disabled}
            className={cn(
              "border-border rounded-md border p-3",
              selected === null && "border-primary bg-primary/5",
            )}
            onPress={() => choose(null)}
          >
            <Text>None</Text>
          </Pressable>
        )}
        {shown.map((group) => {
          const open =
            !several || only === group.key || opened.includes(group.key)
          const visible = open
            ? group.releases
            : group.releases.filter(
                (release, index) =>
                  index < GROUP_PREVIEW || sameRelease(release, selected),
              )
          const hidden = group.releases.length - visible.length
          return (
            <View key={group.key} className="gap-2">
              {headed && (
                <View>
                  <Text className="font-semibold">
                    {group.label}
                    {group.language ? ` · ${group.language}` : ""}
                  </Text>
                  {group.fullNames && (
                    <Text
                      className="text-muted-foreground text-sm"
                      numberOfLines={open ? undefined : 2}
                    >
                      {group.fullNames}
                    </Text>
                  )}
                </View>
              )}
              {visible.map((release) => (
                <ReleaseRow
                  key={releaseKey(release)}
                  format={format}
                  release={release}
                  work={work}
                  checked={sameRelease(selected, release)}
                  recommended={sameRelease(recommended, release)}
                  disabled={disabled}
                  choose={choose}
                />
              ))}
              {hidden > 0 && (
                <Button
                  variant="ghost"
                  className="self-start"
                  disabled={disabled}
                  onPress={() => setOpened([...opened, group.key])}
                >
                  <Text className="text-primary">
                    Show {hidden} more {hidden === 1 ? "version" : "versions"}
                  </Text>
                </Button>
              )}
            </View>
          )
        })}
        {!releases.length && (
          <Text className="text-muted-foreground">No versions found.</Text>
        )}
      </View>
    </View>
  )
}

function Picker({
  serverUuid,
  target,
  work,
  config,
  refreshConfig,
  previousRelease,
}: {
  serverUuid: UUID
  target: RequestPickerTarget
  work: ChosenWork
  config: RequestConfig
  refreshConfig: () => void
  previousRelease?: Pick<Release, "source" | "id" | "kind"> | null
}) {
  const router = useRouter()
  const dispatch = useAppDispatch()
  const replacement = "requestUuid" in target
  const addFormat = !replacement && target.kind === "add_format"
  const resolved = !replacement && (addFormat || target.resolved === true)
  const needsTitle =
    !replacement &&
    !resolved &&
    (target.kind === "gap" || target.kind === "successor")
  const [title, setTitle] = useState(work.title)
  const [searched, setSearched] = useState<{
    work: ChosenWork
    result: RequestSearchResult
  } | null>(null)
  const [picks, setPicks] = useState<Picks>(NO_PICKS)
  const [expanded, setExpanded] = useState<RequestFormat | null>(null)
  const [blocked, setBlocked] = useState<string[]>(() =>
    previousRelease ? [releaseKey(previousRelease)] : [],
  )
  const [chooseShelf, setChooseShelf] = useState(false)
  const [addedCopy, setAddedCopy] = useState<LibraryCopy | null>(null)
  const [savedForLater, setSavedForLater] = useState(false)
  const autoSearched = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [search, { isLoading: searching }] =
    serverApi.useSearchRequestReleasesMutation()
  const [setCollection, { isLoading: savingShelf }] =
    serverApi.useUpdateRequestConfigMutation()
  const [create, { isLoading: creating }] = serverApi.useCreateRequestMutation()
  const [replace, { isLoading: replacing }] =
    serverApi.useReplaceRequestReleaseMutation()
  const [addToShelf, { isLoading: adding }] =
    serverApi.useAddRequestCopyToShelfMutation()
  const [setPickState, { isLoading: updatingPick }] =
    serverApi.useSetRecommendationPickStateMutation()
  const [setPickAvailability] =
    serverApi.useSetRecommendationPickAvailabilityMutation()
  const busy =
    searching || savingShelf || creating || replacing || adding || updatingPick
  const mustChooseShelf = !replacement && (chooseShelf || !config.collection)
  const canSearch =
    !!title.trim() && (!needsTitle || title.trim() !== work.title.trim())
  const seriesUuid = replacement ? null : target.input.seriesUuid
  const recommendationUuid = replacement
    ? null
    : target.input.recommendationUuid
  const library = searched?.result.library
  const mine =
    addedCopy ??
    (replacement
      ? undefined
      : addFormat
        ? library?.mine.find((copy) => copy.bookUuid === target.bookUuid)
        : usableCopy(library?.mine))
  const shelfBookUuid = mine?.ebook && mine.audiobook ? mine.bookUuid : null
  const elsewhere =
    !mine && !replacement && !addFormat
      ? usableCopy(library?.elsewhere)
      : undefined
  const addFormatBookUuid = addFormat ? target.bookUuid : mine?.bookUuid
  const lockedFormat =
    "format" in target
      ? target.format
      : mine?.ebook
        ? "audio"
        : mine?.audiobook
          ? "ebook"
          : null
  const formats = lockedFormat ? [lockedFormat] : FORMATS
  const ebook = lockedFormat === "audio" ? null : picks.ebook
  const audio = lockedFormat === "ebook" ? null : picks.audio
  const found = (format: RequestFormat) =>
    (format === "ebook" ? searched?.result.ebooks : searched?.result.audios) ??
    []
  const {
    missing,
    unsure,
    notFound,
    available,
    line: availabilityLine,
  } = formatAvailability(
    searched && !shelfBookUuid && !elsewhere ? formats : [],
    (format) =>
      found(format).some(
        (release) =>
          !release.excluded && !blocked.includes(releaseKey(release)),
      ),
    (format) => found(format).some((release) => release.unopened),
  )
  const couldNotCheck = unsure.length > 0

  const runAutomaticSearch = useEffectEvent(() => {
    void searchFor(work)
  })
  // A known book, or a replacement for a request's version: search on open.
  const searchOnOpen = resolved || replacement
  useEffect(() => {
    if (!searchOnOpen || mustChooseShelf || autoSearched.current) return
    autoSearched.current = true
    runAutomaticSearch()
  }, [searchOnOpen, mustChooseShelf])

  const recordNotFound = useEffectEvent(async (uuid: UUID) => {
    try {
      await setPickState({
        serverUuid,
        recommendationUuid: uuid,
        state: "not_found",
      }).unwrap()
    } catch (cause) {
      setError(
        requestErrorMessage(cause, "Could not update this recommendation."),
      )
    }
  })
  useEffect(() => {
    if (searched && notFound && !couldNotCheck && recommendationUuid)
      void recordNotFound(recommendationUuid)
  }, [searched, notFound, couldNotCheck, recommendationUuid])
  // The card says which format can be fetched; only a search over both
  // formats can tell. The card is a hint, so a failed save is left alone.
  const searchedBoth =
    !!searched && !shelfBookUuid && !elsewhere && formats.length === 2
  useEffect(() => {
    if (!searchedBoth || notFound || couldNotCheck || !recommendationUuid)
      return
    void setPickAvailability({
      serverUuid,
      recommendationUuid,
      availableFormat: available,
    })
  }, [
    searchedBoth,
    notFound,
    couldNotCheck,
    recommendationUuid,
    available,
    serverUuid,
    setPickAvailability,
  ])

  async function searchFor(chosenWork: ChosenWork, lost?: RankedRelease) {
    const hidden = lost ? [...blocked, releaseKey(lost)] : blocked
    if (lost) {
      setBlocked(hidden)
      setPicks((previous) => ({ ...previous, [lost.kind]: null }))
      setExpanded(lost.kind)
    } else {
      setError(null)
      setSavedForLater(false)
      setExpanded(null)
    }
    try {
      const result = await search({
        serverUuid,
        work: chosenWork,
        ...(seriesUuid ? { seriesUuid } : {}),
      }).unwrap()
      setSearched({ work: chosenWork, result })
      const nextPick = (format: RequestFormat) => {
        if (lost?.kind === format) return null
        const previous = picks[format]
        if (lost) {
          const releases = format === "ebook" ? result.ebooks : result.audios
          return previous
            ? (releases.find(
                (release) =>
                  sameRelease(release, previous) &&
                  !release.excluded &&
                  !hidden.includes(releaseKey(release)),
              ) ?? null)
            : null
        }
        const suggested = result.recommendation[format]
        return suggested &&
          !suggested.excluded &&
          !hidden.includes(releaseKey(suggested))
          ? suggested
          : null
      }
      const next = { ebook: nextPick("ebook"), audio: nextPick("audio") }
      setPicks(next)
      if (!lost && "format" in target && !next[target.format])
        setExpanded(target.format)
    } catch (cause) {
      const message = requestErrorMessage(
        cause,
        "Could not find versions. Try again.",
      )
      setError(lost ? `${NO_ONE_SHARING} ${message}` : message)
    }
  }

  async function saveShelf(collection: UUID) {
    setError(null)
    try {
      await setCollection({ serverUuid, collection }).unwrap()
      setChooseShelf(false)
    } catch (cause) {
      setError(
        requestErrorMessage(cause, "Could not save your shelf. Try again."),
      )
      if (requestErrorCode(cause) === "invalid-collection") refreshConfig()
    }
  }

  function showActionError(cause: unknown, fallback: string) {
    setError(pickerErrorMessage(cause, fallback))
    if (requestErrorCode(cause) === "no-collection") {
      setChooseShelf(true)
      refreshConfig()
    }
  }

  async function submit() {
    if (!searched) return
    setError(null)
    try {
      if (replacement) {
        const release = releaseRef(picks[target.format])
        if (!release) return
        await replace({
          serverUuid,
          requestUuid: target.requestUuid,
          format: target.format,
          release,
        }).unwrap()
        if (router.canGoBack()) router.back()
        else router.replace("/")
        return
      }
      const created = await create({
        serverUuid,
        work: searched.work,
        kind: addFormatBookUuid ? "add_format" : target.kind,
        input: target.input,
        ebook: releaseRef(ebook),
        audio: releaseRef(audio),
        ...(addFormatBookUuid ? { bookUuid: addFormatBookUuid } : {}),
      }).unwrap()
      // Show the request just sent; going back from it returns to where the
      // reader asked (the helper, the series, the book), or Home after a
      // typed title.
      const detail = requestDetailHref(serverUuid, created.uuid)
      if (!resolved) {
        router.dismissTo("/")
        router.push(detail)
      } else router.replace(detail)
    } catch (cause) {
      showActionError(cause, "Could not start the request. Try again.")
      const code = requestErrorCode(cause)
      // A version no one shares, or one the server refuses, drops out of the
      // picks and the next best one is offered.
      const lost =
        code === "no-seeders-ebook" || code === "excluded-ebook"
          ? picks.ebook
          : code === "no-seeders-audio" || code === "excluded-audio"
            ? picks.audio
            : null
      if (lost) await searchFor(searched.work, lost)
    }
  }

  async function addCopy(copy: LibraryCopy) {
    if (!searched) return
    const { bookUuid } = copy
    setError(null)
    try {
      await addToShelf({ serverUuid, bookUuid, work: searched.work }).unwrap()
      setAddedCopy(copy)
      dispatch(
        serverApi.endpoints.listBooks.initiate(
          { serverUuid },
          { forceRefetch: true, subscribe: false },
        ),
      )
    } catch (cause) {
      showActionError(
        cause,
        "Could not add this book to your shelf. Try again.",
      )
    }
  }

  async function saveForLater() {
    if (!recommendationUuid) return
    setError(null)
    try {
      await setPickState({
        serverUuid,
        recommendationUuid,
        state: "saved",
      }).unwrap()
      setSavedForLater(true)
    } catch (cause) {
      setError(
        requestErrorMessage(
          cause,
          "Could not save this recommendation. Try again.",
        ),
      )
    }
  }
  const recommendation = searched?.result.recommendation
  const recommended =
    recommendation &&
    formats.every((format) =>
      sameRelease(picks[format], recommendation[format]),
    )
  // The API gives one reason line for the pair, not separate format reasons.
  const reasons =
    recommended &&
    (!lockedFormat ||
      !recommendation[lockedFormat === "ebook" ? "audio" : "ebook"])
      ? recommendation.reasons
      : []
  const selected = !!(ebook || audio)
  const submitLabel =
    ebook && audio
      ? "Get this pair"
      : audio || lockedFormat === "audio"
        ? "Get this audiobook"
        : "Get this ebook"

  return (
    <RequestPage>
      <View className="gap-2">
        {needsTitle ? (
          <>
            <Text variant="h3">Confirm the book title</Text>
            <Input
              accessibilityLabel="Book title"
              placeholder="Book title"
              value={title}
              editable={!busy}
              onChangeText={(value) => {
                setTitle(value)
                setSearched(null)
                setPicks(NO_PICKS)
                setExpanded(null)
                setBlocked([])
                setAddedCopy(null)
                setError(null)
              }}
            />
            <Text className="text-muted-foreground text-sm">
              Enter the title of the book you want.
            </Text>
          </>
        ) : (
          <Text variant="h3">{work.title}</Text>
        )}
        {!!work.authors.length && (
          <Text className="text-muted-foreground">
            {work.authors.join(", ")}
          </Text>
        )}
        {work.series && (
          <Text className="text-muted-foreground">
            {work.series.name}
            {work.series.position === null ? "" : ` · #${work.series.position}`}
          </Text>
        )}
      </View>
      {error && <RequestError>{error}</RequestError>}
      {mustChooseShelf ? (
        <RequestShelfChoices
          collections={config.collections}
          disabled={busy}
          saving={savingShelf}
          onChoose={(uuid) => void saveShelf(uuid)}
        />
      ) : shelfBookUuid ? (
        <View className="gap-3">
          <Text>
            {addedCopy
              ? "Added to your shelf."
              : "Already on your shelf in both formats."}
          </Text>
          <OpenRequestedBook serverUuid={serverUuid} bookUuid={shelfBookUuid} />
        </View>
      ) : elsewhere ? (
        <View className="items-start gap-3">
          <Text>
            {elsewhere.ebook && elsewhere.audiobook
              ? "Both formats are already in the household library."
              : `The ${elsewhere.ebook ? "ebook" : "audiobook"} is in the household library. Add it to your shelf to get the missing format.`}
          </Text>
          <Button disabled={busy} onPress={() => addCopy(elsewhere)}>
            <Text>{adding ? "Adding…" : "Add to my shelf"}</Text>
          </Button>
        </View>
      ) : (
        <>
          {mine && !addFormat && (
            <View className="gap-2">
              <Text>
                {addedCopy ? "Added to your shelf." : "Already on your shelf."}
                {lockedFormat &&
                  ` Get the missing ${REQUEST_FORMAT_LABEL[lockedFormat].toLowerCase()} below.`}
              </Text>
              <OpenRequestedBook
                serverUuid={serverUuid}
                bookUuid={mine.bookUuid}
              />
            </View>
          )}
          <Button
            variant={searched ? "outline" : "default"}
            disabled={!canSearch || busy}
            className="self-start"
            onPress={() => searchFor({ ...work, title: title.trim() })}
          >
            <Text>
              {searching
                ? "Searching…"
                : searched
                  ? "Search again"
                  : "Find versions"}
            </Text>
          </Button>
          {searched && (
            <View className="gap-3">
              {notFound && (
                <View className="items-start gap-2">
                  <Text accessibilityLiveRegion="polite">
                    {savedForLater
                      ? couldNotCheck
                        ? "Saved for later"
                        : "Not found right now — saved for later"
                      : couldNotCheck
                        ? "No version is ready to download yet."
                        : `Not found right now: ${missing.map((format) => REQUEST_FORMAT_LABEL[format].toLowerCase()).join(", ")}.`}
                  </Text>
                  {recommendationUuid && !savedForLater && (
                    <Button
                      variant="outline"
                      disabled={busy}
                      onPress={saveForLater}
                    >
                      <Text>Save for later</Text>
                    </Button>
                  )}
                </View>
              )}
              {couldNotCheck && (
                <Text accessibilityLiveRegion="polite">
                  A collection that may hold the{" "}
                  {unsure
                    .map((format) => REQUEST_FORMAT_LABEL[format].toLowerCase())
                    .join(" and ")}{" "}
                  couldn’t be opened. Search again in about 10 minutes.
                </Text>
              )}
              {availabilityLine && (
                <Text accessibilityLiveRegion="polite">{availabilityLine}</Text>
              )}
              <View className="border-border bg-card gap-1 rounded-lg border p-4">
                <Text className="font-semibold">
                  {recommended && selected ? "Recommended" : "Your picks"}
                </Text>
                <Text>
                  {formats
                    .map(
                      (format) =>
                        `${REQUEST_FORMAT_LABEL[format]}: ${releaseSummary(format, picks[format], searched.work)}`,
                    )
                    .join(" · ")}
                </Text>
                {reasons.length > 0 && (
                  <Text className="text-muted-foreground text-sm">
                    {reasons.join(" · ")}
                  </Text>
                )}
                {!selected && !notFound && (
                  <Text className="text-muted-foreground text-sm">
                    Choose a version to continue.
                  </Text>
                )}
              </View>
              <View className="flex-row flex-wrap gap-2">
                {formats.map((format) => (
                  <Button
                    key={format}
                    variant="outline"
                    disabled={busy}
                    accessibilityState={{
                      expanded: expanded === format,
                      disabled: busy,
                    }}
                    onPress={() =>
                      setExpanded(expanded === format ? null : format)
                    }
                  >
                    <Text>
                      {expanded === format ? "Hide" : "Change"}{" "}
                      {REQUEST_FORMAT_LABEL[format].toLowerCase()}
                    </Text>
                  </Button>
                ))}
              </View>
              {expanded && formats.includes(expanded) && (
                <ReleaseOptions
                  key={expanded}
                  format={expanded}
                  releases={(expanded === "ebook"
                    ? searched.result.ebooks
                    : searched.result.audios
                  ).filter((release) => !blocked.includes(releaseKey(release)))}
                  work={searched.work}
                  selected={picks[expanded]}
                  recommended={recommendation?.[expanded] ?? null}
                  allowNone={!replacement}
                  disabled={busy}
                  choose={(release) => {
                    setPicks({ ...picks, [expanded]: release })
                    setExpanded(null)
                    setError(null)
                  }}
                />
              )}
              <Button
                className="self-start"
                disabled={!selected || busy}
                onPress={submit}
              >
                <Text>{creating || replacing ? "Starting…" : submitLabel}</Text>
              </Button>
            </View>
          )}
        </>
      )}
    </RequestPage>
  )
}

export default function NewRequestScreen() {
  const params = useLocalSearchParams<RequestPickerParams>()
  const target = parsePickerTarget(params)
  const title =
    target && "requestUuid" in target
      ? `Pick another ${REQUEST_FORMAT_LABEL[target.format].toLowerCase()}`
      : target?.kind === "add_format"
        ? target.format === "audio"
          ? "Add narration"
          : "Add ebook"
        : "Get a book"
  return (
    <>
      <Stack.Screen options={{ title }} />
      <RequestPickerContent
        serverParam={params["serverUuid"]}
        target={target}
      />
    </>
  )
}

function RequestPickerContent({
  serverParam,
  target,
}: {
  serverParam: string | undefined
  target: RequestPickerTarget | null
}) {
  const { serverUuid, isLoading } = useRequestServer(serverParam)
  const { config, configFailure, isFetching, refetch } =
    useRequestConfig(serverUuid)
  const replacement = target && "requestUuid" in target ? target : null
  const detail = serverApi.useGetRequestQuery(
    serverUuid && config?.enabled && replacement
      ? { serverUuid, requestUuid: replacement.requestUuid }
      : skipToken,
    { refetchOnMountOrArgChange: true },
  )

  if (configFailure) {
    return (
      <RequestPage>
        <RequestError>{configFailure.message}</RequestError>
        <Button variant="outline" onPress={() => configFailure.retry()}>
          <Text>Try again</Text>
        </Button>
      </RequestPage>
    )
  }
  if (requestErrorStatus(detail.error) === 403) return <OtherRequestAccount />
  if (
    isLoading ||
    (!config && isFetching) ||
    (replacement && detail.isFetching && !detail.currentData)
  ) {
    return (
      <RequestPage>
        <Text>Loading…</Text>
      </RequestPage>
    )
  }
  if (!serverUuid || !config?.enabled) {
    return (
      <RequestPage>
        <Text>Book requests aren’t available on this server.</Text>
      </RequestPage>
    )
  }
  if (!target)
    return (
      <RequestPage>
        <Text>No book was selected.</Text>
      </RequestPage>
    )
  if ("requestUuid" in target) {
    const request = detail.isError ? undefined : detail.currentData
    if (!request)
      return (
        <RequestPage>
          <RequestError>Could not load this request.</RequestError>
        </RequestPage>
      )
    if (!canPickRequestRelease(request[target.format].status)) {
      return (
        <RequestPage>
          <Text>This format no longer needs a new version.</Text>
        </RequestPage>
      )
    }
    return (
      <Picker
        key={`${serverUuid}:${target.requestUuid}:${target.format}`}
        serverUuid={serverUuid}
        target={target}
        work={request.work}
        config={config}
        refreshConfig={refetch}
        previousRelease={request[target.format].release}
      />
    )
  }
  return (
    <Picker
      key={JSON.stringify([serverUuid, target])}
      serverUuid={serverUuid}
      target={target}
      work={target.work}
      config={config}
      refreshConfig={refetch}
    />
  )
}
