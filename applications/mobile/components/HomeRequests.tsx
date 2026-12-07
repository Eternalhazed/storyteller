import { skipToken } from "@reduxjs/toolkit/query"
import type { RequestView } from "@storyteller/web/src/requests/http"
import type { ReaderSync } from "@storyteller/web/src/syncs"
import { Image } from "expo-image"
import { Link } from "expo-router"
import { ChevronRight, Download, RotateCcw } from "lucide-react-native"
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react"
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
import { useRequestsEnabled } from "@/hooks/useBookRequests"
import { useIsNotBackground } from "@/hooks/useIsNotBackground"
import { useAppDispatch } from "@/store/appState"
import {
  useGetServerAccessTokenQuery,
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
}

type ReportActivity = (
  account: string,
  requests: RequestView[] | undefined,
  syncs: ReaderSync[] | undefined,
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
  const enabled = useRequestsEnabled(serverUuid)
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
  // Resubscribing on Home focus or app foreground refetches immediately,
  // without polling while the screen isn't visible.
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
  useEffect(() => {
    reportActivity(account, visibleRequests, visibleSyncs)
  }, [account, reportActivity, visibleRequests, visibleSyncs])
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

/**
 * Polls each signed-in account's open requests and narration syncs while
 * `focused`, and renders `children` with them merged into one list.
 */
function BookActivityFeed({
  focused,
  children,
}: {
  focused: boolean
  children: (items: ActivityItem[]) => ReactNode
}) {
  const foreground = useIsNotBackground()
  const { currentData: servers } = useListServersQuery()
  const [byAccount, setByAccount] = useState<
    ReadonlyMap<string, ServerActivity>
  >(() => new Map())
  const reportActivity = useCallback<ReportActivity>(
    (account, requests, syncs) => {
      setByAccount((previous) => {
        const existing = previous.get(account)
        if (existing?.requests === requests && existing?.syncs === syncs) {
          return previous
        }
        const next = new Map(previous)
        if (requests || syncs) next.set(account, { requests, syncs })
        else next.delete(account)
        return next
      })
    },
    [],
  )
  const connected = servers?.filter((server) => server.username) ?? []
  const items = connected.flatMap((server) => {
    const current = byAccount.get(accountKey(server))
    return mergeHomeRequestActivity(server, current?.requests, current?.syncs)
  })

  return (
    <>
      {connected.map((server) => (
        <ServerHomeRequests
          key={accountKey(server)}
          server={server}
          focused={focused && foreground}
          reportActivity={reportActivity}
        />
      ))}
      {children(items)}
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

export function HomeRequests({ focused }: { focused: boolean }) {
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

  return (
    <BookActivityFeed focused={focused}>
      {(all) => {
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
      }}
    </BookActivityFeed>
  )
}

/**
 * Every request and narration sync in progress, as a full screen: each row's
 * native menu and the list's scrolling work as on any other screen.
 */
export function BookActivity({ focused }: { focused: boolean }) {
  return (
    <BookActivityFeed focused={focused}>
      {(items) =>
        items.length ? (
          <View className="gap-2">
            {items.map((item) =>
              "request" in item ? (
                <RequestSummary
                  key={`${accountKey(item.server)}:request:${item.request.uuid}`}
                  request={item.request}
                  serverUuid={item.server.uuid}
                  home
                />
              ) : (
                <HomeSyncSummary
                  key={`${accountKey(item.server)}:sync:${item.sync.bookUuid}`}
                  sync={item.sync}
                  server={item.server}
                />
              ),
            )}
          </View>
        ) : (
          <Text className="text-muted-foreground">
            Nothing is downloading or syncing right now.
          </Text>
        )
      }
    </BookActivityFeed>
  )
}
