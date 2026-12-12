import { skipToken } from "@reduxjs/toolkit/query"
import type { RequestView } from "@storyteller/web/src/requests/http"
import type { ReaderSync } from "@storyteller/web/src/syncs"
import { Image } from "expo-image"
import { Link } from "expo-router"
import { ChevronRight, Download, RotateCcw } from "lucide-react-native"
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import {
  Pressable,
  View,
  type ViewStyle,
  useWindowDimensions,
} from "react-native"
import { Gesture, GestureDetector } from "react-native-gesture-handler"
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated"
import { scheduleOnRN } from "react-native-worklets"

import type { Server } from "@/database/servers"
import { useRequestConfig } from "@/hooks/useBookRequests"
import { useIsFocused } from "@/hooks/useIsFocused"
import { useIsNotBackground } from "@/hooks/useIsNotBackground"
import { useAppDispatch, useAppSelector } from "@/store/appState"
import { requestListHref } from "@/store/requestNavigation"
import {
  useGetServerAccessTokenQuery,
  useListBooksQuery,
  useListServersQuery,
} from "@/store/localApi"
import {
  requestReadaloudRepair,
  useReadaloudRepairFeedback,
} from "@/store/readaloudRepair"
import {
  RETRY_NARRATION_SYNC_LABEL,
  isReadaloudRepairPending,
} from "@/store/readaloudRepairState"
import { requestErrorStatus } from "@/store/requestErrors"
import { serverApi } from "@/store/serverApi"
import { type UUID } from "@/uuid"

import { ActivityTransfers } from "./ActivityTransfers"
import {
  groupBookActivity,
  groups,
  type BookActivityRow,
} from "./readingActivity"
import { HomeStripProgress } from "./HomeStripProgress"
import {
  OpenRequestedBook,
  RequestCover,
  RequestSummary,
} from "./RequestSummary"
import {
  getHomeRequestActivity,
  hasActiveHomeActivity,
  homeHideTargets,
  isActiveNarrationSync,
  isHiddenFromHome,
  mergeHomeRequestActivity,
} from "./homeRequestActivity"
import { homeSyncStatus } from "./homeRequestStatus"
import { Button } from "./ui/button"
import { Icon } from "./ui/icon"
import { Text } from "./ui/text"

type ServerActivity = {
  requests: RequestView[] | undefined
  syncs: ReaderSync[] | undefined
  status: "loading" | "error" | "ready"
  enabled: boolean
}

type ReportActivity = (
  account: string,
  requests: RequestView[] | undefined,
  syncs: ReaderSync[] | undefined,
  status?: ServerActivity["status"],
  enabled?: boolean,
) => void

function accountKey(server: Server) {
  return `${server.uuid}:${server.username}`
}

function isUnavailable(error: unknown) {
  const status = requestErrorStatus(error)
  return status === 401 || status === 403 || status === 404
}

function ServerHomeRequests({
  server,
  focused,
  reportActivity,
}: {
  server: Server
  focused: boolean
  reportActivity: ReportActivity
}) {
  const serverUuid = server.uuid
  const account = accountKey(server)
  const config = useRequestConfig(serverUuid)
  const enabled = config.config?.enabled === true
  const dispatch = useAppDispatch()
  const requestArgs = enabled ? { serverUuid, open: true as const } : skipToken
  const syncArgs = { serverUuid }
  const {
    currentData: requests,
    error: requestError,
    fulfilledTimeStamp,
  } = serverApi.endpoints.listRequests.useQueryState(requestArgs)
  const { currentData, error: syncError } =
    serverApi.endpoints.listSyncs.useQueryState(syncArgs)
  const requestsUnavailable = isUnavailable(requestError)
  const syncsUnavailable = isUnavailable(syncError)
  const visibleRequests = enabled && !requestsUnavailable ? requests : undefined
  const visibleSyncs = syncsUnavailable ? undefined : currentData?.syncs
  const pollingInterval = hasActiveHomeActivity(visibleRequests, visibleSyncs)
    ? 5_000
    : 0
  // All browse tabs share the same subscriptions. Pause outside the tabs.
  serverApi.endpoints.listRequests.useQuerySubscription(
    focused ? requestArgs : skipToken,
    {
      pollingInterval: requestsUnavailable ? 0 : pollingInterval,
      refetchOnMountOrArgChange: true,
    },
  )
  serverApi.endpoints.listSyncs.useQuerySubscription(
    focused ? syncArgs : skipToken,
    {
      pollingInterval: syncsUnavailable ? 0 : pollingInterval,
      refetchOnMountOrArgChange: true,
    },
  )
  const refreshed = useRef(new Map<UUID, string>())
  useEffect(() => {
    if (!focused || !visibleRequests) return

    for (const { uuid, bookUuid, ebook, audio, sync } of visibleRequests) {
      const readyFormats = [
        ebook.status === "ready" && "ebook",
        audio.status === "ready" && "audio",
        sync.status === "done" && "read-along",
      ]
        .filter(Boolean)
        .join(",")
      if (!readyFormats || readyFormats === refreshed.current.get(uuid))
        continue
      refreshed.current.set(uuid, readyFormats)

      // This query upserts the book in SQLite and invalidates the local book
      // list. Invalidating the local list by itself would reread stale rows.
      void dispatch(
        serverApi.endpoints.getBook.initiate(
          { serverUuid, bookUuid },
          { forceRefetch: true, subscribe: false },
        ),
      ).then(({ isSuccess }) => {
        if (!isSuccess && refreshed.current.get(uuid) === readyFormats) {
          refreshed.current.delete(uuid)
        }
      })
    }
  }, [dispatch, focused, fulfilledTimeStamp, serverUuid, visibleRequests])
  const activeSyncs = useRef(new Set<UUID>())
  useEffect(() => {
    if (!focused || !visibleSyncs || syncError) return

    const remaining = new Set(visibleSyncs.map(({ bookUuid }) => bookUuid))
    for (const bookUuid of activeSyncs.current) {
      if (remaining.has(bookUuid)) continue
      // The feed drops completed jobs; refresh the book so the new read-along
      // becomes available in the local library without opening the book page.
      void dispatch(
        serverApi.endpoints.getBook.initiate(
          { serverUuid, bookUuid },
          { forceRefetch: true, subscribe: false },
        ),
      )
    }
    activeSyncs.current = new Set(
      visibleSyncs
        .filter(({ status }) => isActiveNarrationSync(status))
        .map(({ bookUuid }) => bookUuid),
    )
  }, [dispatch, focused, serverUuid, syncError, visibleSyncs])
  const status =
    config.isError ||
    requestError ||
    (syncError && requestErrorStatus(syncError) !== 404)
      ? "error"
      : config.isLoading ||
          (enabled && !requests) ||
          (!currentData && !syncError)
        ? "loading"
        : "ready"
  useEffect(() => {
    reportActivity(account, visibleRequests, visibleSyncs, status, enabled)
  }, [account, reportActivity, visibleRequests, visibleSyncs, status, enabled])
  useEffect(
    () => () => reportActivity(account, undefined, undefined),
    [account, reportActivity],
  )
  return null
}

function SyncCover({
  coverPath,
  server,
}: {
  coverPath: ReaderSync["coverPath"]
  server: Server
}) {
  const { currentData: accessToken } = useGetServerAccessTokenQuery(
    coverPath
      ? { serverUuid: server.uuid, username: server.username }
      : skipToken,
    { refetchOnMountOrArgChange: true },
  )
  const url = coverPath ? new URL(coverPath, server.baseUrl) : null
  const sameOrigin = url?.origin === new URL(server.baseUrl).origin
  return (
    <View className="bg-secondary size-full items-center justify-center overflow-hidden rounded">
      {url && sameOrigin && accessToken ? (
        <Image
          style={{ flex: 1, height: "100%", width: "100%" }}
          alt=""
          aria-hidden
          cachePolicy="none"
          source={{
            uri: url.toString(),
            headers: { Authorization: `Bearer ${accessToken}` },
          }}
        />
      ) : (
        <Icon as={Download} size={18} className="text-muted-foreground" />
      )}
    </View>
  )
}

function HomeSyncSummary({
  server,
  sync,
  onNavigate,
}: {
  server: Server
  sync: ReaderSync
  onNavigate?: () => void
}) {
  const dispatch = useAppDispatch()
  const args = { serverUuid: server.uuid, bookUuid: sync.bookUuid }
  const repair = useReadaloudRepairFeedback(args)
  const feedback = repair?.reason === "sync-failed" ? repair : null
  const retrying =
    feedback?.outcome === "requesting" || isReadaloudRepairPending(feedback)
  const failed = sync.status === "failed"
  const [openError, setOpenError] = useState<string | null>(null)
  const message = openError ?? feedback?.message ?? (failed ? sync.error : null)
  const [setHidden, { isLoading: updating }] =
    serverApi.useSetActivityHiddenFromHomeMutation()
  const { label, percent } = homeSyncStatus(sync.status, sync)

  return (
    <View className="border-border bg-card gap-1 rounded-xl border p-2">
      <View className="flex-row items-center gap-2">
        <View className="h-16 w-11 shrink-0">
          <SyncCover coverPath={sync.coverPath} server={server} />
        </View>
        <View className="min-w-0 flex-1 gap-1">
          <Text className="font-semibold" numberOfLines={1}>
            {sync.title}
          </Text>
          <Text className="text-muted-foreground text-xs">{label}</Text>
          {percent !== undefined && (
            <HomeStripProgress label={label} percent={percent} />
          )}
        </View>
        <View className="shrink-0 flex-row items-center gap-1">
          {failed && feedback?.outcome !== "unavailable" && (
            <Button
              variant="outline"
              size="icon"
              className="min-h-11 min-w-11"
              accessibilityLabel={`${RETRY_NARRATION_SYNC_LABEL} for ${sync.title}`}
              accessibilityState={{ busy: retrying }}
              disabled={retrying}
              onPress={() => {
                void requestReadaloudRepair(dispatch, {
                  ...args,
                  reason: "sync-failed",
                  fingerprint: null,
                  downloadAfterRepair: false,
                })
              }}
            >
              <Icon as={RotateCcw} size={18} />
            </Button>
          )}
          <OpenRequestedBook
            {...args}
            label={`Open ${sync.title}`}
            compact={{ onError: setOpenError }}
            onOpened={onNavigate}
          />
        </View>
      </View>
      {sync.hiddenFromHome && (
        <Button
          variant="ghost"
          disabled={updating}
          onPress={async () => {
            setOpenError(null)
            const result = await setHidden({
              serverUuid: server.uuid,
              requests: [],
              syncs: [{ bookUuid: sync.bookUuid, jobUuid: sync.jobUuid }],
              hidden: false,
            })
            if (result.error) setOpenError("Could not update Home. Try again.")
          }}
        >
          <Text>Show on Home</Text>
        </Button>
      )}
      {message && (
        <Text
          className="text-muted-foreground text-xs"
          accessibilityLiveRegion="polite"
          numberOfLines={3}
        >
          {message}
        </Text>
      )}
    </View>
  )
}

type ActivityItem = ReturnType<typeof mergeHomeRequestActivity<Server>>[number]

function activityItemKey(item: ActivityItem) {
  return `${accountKey(item.server)}:${"request" in item ? `request:${item.request.uuid}` : `sync:${item.sync.bookUuid}`}`
}

const Activity = createContext<{
  items: ActivityItem[]
  rows: BookActivityRow[]
  history: Server[]
  loading: boolean
  failed: boolean
  retry: () => void
} | null>(null)

function useActivity() {
  const value = useContext(Activity)
  if (!value)
    throw new Error("Book activity requires the main navigation provider")
  return value
}

export function useAttentionCount() {
  const { rows } = useActivity()
  return rows.filter((row) => row.section === "Needs attention").length
}

export function ActivityProvider({ children }: { children: ReactNode }) {
  const focused = useIsFocused()
  const foreground = useIsNotBackground()
  const {
    currentData: servers,
    isLoading,
    isError,
    refetch,
  } = useListServersQuery()
  const books = useListBooksQuery()
  const active = useAppSelector((state) => state.transferFeedback.download)
  const [revision, setRevision] = useState(0)
  const [byAccount, setByAccount] = useState<
    ReadonlyMap<string, ServerActivity>
  >(() => new Map())
  const reportActivity = useCallback<ReportActivity>(
    (account, requests, syncs, status, enabled = false) => {
      setByAccount((previous) => {
        const existing = previous.get(account)
        if (
          existing?.requests === requests &&
          existing?.syncs === syncs &&
          existing?.status === status &&
          existing?.enabled === enabled
        ) {
          return previous
        }
        const next = new Map(previous)
        if (status) next.set(account, { requests, syncs, status, enabled })
        else next.delete(account)
        return next
      })
    },
    [],
  )
  const connected = useMemo(
    () => servers?.filter((server) => server.username) ?? [],
    [servers],
  )
  const items = useMemo(
    () =>
      connected.flatMap((server) => {
        const current = byAccount.get(accountKey(server))
        return mergeHomeRequestActivity(
          server,
          current?.requests,
          current?.syncs,
        )
      }),
    [connected, byAccount],
  )
  const rows = useMemo(
    () => groupBookActivity(items, books.currentData ?? [], active),
    [items, books.currentData, active],
  )
  const status = (server: Server) => byAccount.get(accountKey(server))?.status
  const loading =
    isLoading ||
    books.isLoading ||
    connected.some((server) => !status(server) || status(server) === "loading")
  const failed =
    isError ||
    books.isError ||
    connected.some((server) => status(server) === "error")
  const history = connected.filter(
    (server) => byAccount.get(accountKey(server))?.enabled,
  )
  function retry() {
    if (isError) void refetch()
    if (books.isError) void books.refetch()
    setRevision((previous) => previous + 1)
  }

  return (
    <>
      {connected.map((server) => (
        <ServerHomeRequests
          key={`${accountKey(server)}:${revision}`}
          server={server}
          focused={focused && foreground}
          reportActivity={reportActivity}
        />
      ))}
      <Activity.Provider
        value={{ items, rows, loading, failed, history, retry }}
      >
        {children}
      </Activity.Provider>
    </>
  )
}

/**
 * Home's strip opens Book activity; the book button is a separate action.
 * Swiping it right hides what it shows from Home.
 */
function HomeActivityStrip({
  items,
  onHide,
}: {
  items: ActivityItem[]
  onHide: () => void
}) {
  const activity = getHomeRequestActivity(items)
  const lead = items[0]
  const [dismiss] = serverApi.useDismissRequestMutation()
  const [openError, setOpenError] = useState<string | null>(null)
  const { width } = useWindowDimensions()
  const translateX = useSharedValue(0)
  // the same full swipe as the mini player's, rightward only, and only
  // once the drag is clearly sideways so Home still scrolls
  const swipe = Gesture.Pan()
    .activeOffsetX(16)
    .failOffsetY([-12, 12])
    .onUpdate((event) => {
      "worklet"

      translateX.set(Math.max(0, event.translationX))
    })
    .onEnd((event) => {
      "worklet"

      if (event.translationX > width * 0.25) {
        translateX.set(
          withTiming(width * 1.5, {
            duration: 250,
            easing: Easing.out(Easing.quad),
          }),
        )
        scheduleOnRN(onHide)
      } else {
        translateX.set(
          withTiming(0, { duration: 150, easing: Easing.out(Easing.quad) }),
        )
      }
    })
  const swipeStyle = useAnimatedStyle((): ViewStyle => ({
    transform: [{ translateX: translateX.value }],
  }))
  if (!activity) return null
  const action = activity.action

  return (
    <GestureDetector gesture={swipe}>
      <Animated.View
        className="border-border bg-card mr-3 gap-1 rounded-xl border p-2"
        style={swipeStyle}
        accessibilityActions={[{ name: "hide", label: "Hide from Home" }]}
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === "hide") onHide()
        }}
      >
        <View className="flex-row items-center gap-2">
          <Link href="/activity" asChild>
            <Pressable
              className="active:bg-accent min-w-0 flex-1 flex-row items-center gap-2 rounded-md"
              accessibilityRole="link"
              accessibilityLabel={`Open book activity. ${activity.summary}`}
              accessibilityHint="Swipe right to hide from Home"
            >
              <View className="shrink-0 flex-row items-center">
                {activity.covers.map((item, index) => (
                  <View
                    key={activityItemKey(item)}
                    className={
                      index === 0
                        ? "z-20 h-12 w-8"
                        : index === 1
                          ? "border-card z-10 -ml-2 h-10 w-7 rounded border"
                          : "border-card -ml-2 h-10 w-7 rounded border"
                    }
                  >
                    {"request" in item ? (
                      <RequestCover bookUuid={item.request.bookUuid} />
                    ) : (
                      <SyncCover
                        coverPath={item.sync.coverPath}
                        server={item.server}
                      />
                    )}
                  </View>
                ))}
              </View>
              <View className="min-w-0 flex-1 gap-1">
                <Text
                  className="text-sm font-medium"
                  numberOfLines={1}
                  ellipsizeMode="middle"
                >
                  {activity.heading}
                </Text>
                <Text className="text-muted-foreground text-xs">
                  {activity.label}
                </Text>
                {activity.percent !== undefined && (
                  <HomeStripProgress
                    label={activity.label}
                    percent={activity.percent}
                  />
                )}
              </View>
              <Icon
                as={ChevronRight}
                size={16}
                className="text-muted-foreground"
              />
            </Pressable>
          </Link>
          {lead && "request" in lead && action && (
            <OpenRequestedBook
              serverUuid={lead.server.uuid}
              bookUuid={lead.request.bookUuid}
              label={action.label}
              compact={{ onError: setOpenError, showLabel: true }}
              onOpened={() => {
                if (action.dismissOnOpen)
                  void dismiss({
                    serverUuid: lead.server.uuid,
                    requestUuid: lead.request.uuid,
                  })
              }}
            />
          )}
        </View>
        {openError && (
          <Text
            className="text-destructive text-sm"
            accessibilityLiveRegion="polite"
          >
            {openError}
          </Text>
        )}
      </Animated.View>
    </GestureDetector>
  )
}

/** How long Undo stays offered after a swipe hides the strip. */
const UNDO_MS = 6_000

export function HomeRequests() {
  const { items: all } = useActivity()
  const [setHidden] = serverApi.useSetActivityHiddenFromHomeMutation()
  // What the last swipe hid, shown gone at once and offered back for Undo.
  const [hiding, setHiding] = useState<{
    keys: ReadonlySet<string>
    items: ActivityItem[]
    sent: Promise<boolean>
  } | null>(null)
  const [hideError, setHideError] = useState<string | null>(null)

  useEffect(() => {
    if (!hiding) return
    const timer = setTimeout(() => setHiding(null), UNDO_MS)
    return () => clearTimeout(timer)
  }, [hiding])

  async function send(items: ActivityItem[], hidden: boolean) {
    const results = await Promise.all(
      homeHideTargets(items).map(({ server, requests, syncs }) =>
        setHidden({ serverUuid: server.uuid, hidden, requests, syncs }),
      ),
    )
    return results.every((result) => !result.error)
  }

  function hide(items: ActivityItem[]) {
    setHideError(null)
    const sent = send(items, true)
    setHiding({ keys: new Set(items.map(activityItemKey)), items, sent })
    void sent.then((ok) => {
      if (ok) return
      setHiding(null)
      setHideError("Couldn't hide these from Home. Try again.")
    })
  }

  async function undo() {
    if (!hiding) return
    setHiding(null)
    // the hide has to land first, or it could undo the Undo
    if (!(await hiding.sent)) return
    if (!(await send(hiding.items, false))) {
      setHideError(
        "Couldn't put these back on Home. They're still in Book activity.",
      )
    }
  }

  const items = all.filter(
    (item) =>
      !isHiddenFromHome(item) && !hiding?.keys.has(activityItemKey(item)),
  )
  const lead = items[0]
  return (
    <>
      {lead && (
        <HomeActivityStrip
          key={activityItemKey(lead)}
          items={items}
          onHide={() => hide(items)}
        />
      )}
      {hiding && (
        <View
          className="border-border bg-card mr-3 flex-row items-center gap-2 rounded-xl border p-2"
          accessibilityLiveRegion="polite"
        >
          <Text className="min-w-0 flex-1 text-sm">
            Hidden from Home. Still in Book activity.
          </Text>
          <Button
            size="sm"
            variant="ghost"
            accessibilityLabel="Undo hiding from Home"
            onPress={() => void undo()}
          >
            <Text>Undo</Text>
          </Button>
        </View>
      )}
      {hideError && (
        <Text
          className="text-destructive mr-3 text-sm"
          accessibilityRole="alert"
        >
          {hideError}
        </Text>
      )}
    </>
  )
}

export function BookActivity() {
  const { rows, history, failed, loading, retry } = useActivity()
  return (
    <View className="gap-5">
      {failed && (
        <View className="items-start gap-2">
          <Text accessibilityRole="alert">
            Some activity couldn’t be refreshed. Showing what’s available on
            this device.
          </Text>
          <Button variant="outline" onPress={retry}>
            <Text>Try again</Text>
          </Button>
        </View>
      )}
      {loading && (
        <Text accessibilityLiveRegion="polite">Checking activity…</Text>
      )}
      {!loading && !failed && !rows.length && (
        <Text className="text-muted-foreground">
          No pending downloads, requests or narration syncs.
        </Text>
      )}
      {groups.map((section) => {
        const group = rows.filter((row) => row.section === section)
        if (!group.length) return null
        return (
          <View className="gap-2" key={section}>
            <Text variant="h3" accessibilityRole="header">
              {section}
            </Text>
            {group.map(({ id, book, remote, transfers }) => (
              <View key={id}>
                {remote.map((item) =>
                  "request" in item ? (
                    <RequestSummary
                      key={activityItemKey(item)}
                      request={item.request}
                      serverUuid={item.server.uuid}
                      home
                    />
                  ) : (
                    <HomeSyncSummary
                      key={activityItemKey(item)}
                      server={item.server}
                      sync={item.sync}
                    />
                  ),
                )}
                {book && (
                  <ActivityTransfers
                    book={book}
                    transfers={transfers}
                    named={remote.length > 0}
                  />
                )}
              </View>
            ))}
          </View>
        )
      })}
      {history.map((server) => (
        <Link
          key={accountKey(server)}
          href={requestListHref(server.uuid)}
          asChild
        >
          <Button variant="outline">
            <Text>
              Request history{history.length > 1 ? ` · ${server.username}` : ""}
            </Text>
          </Button>
        </Link>
      ))}
      <Link
        href={{ pathname: "/library", params: { downloaded: "true" } }}
        asChild
      >
        <Button variant="ghost">
          <Text>Books on this device</Text>
        </Button>
      </Link>
    </View>
  )
}
