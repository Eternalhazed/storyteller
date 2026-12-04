import AsyncStorage from "@react-native-async-storage/async-storage"
import { router } from "expo-router"
import * as Notifications from "expo-notifications"
import * as SecureStore from "expo-secure-store"
import { useEffect } from "react"
import { AppState, Platform } from "react-native"

import { getServers } from "@/database/servers"
import { describeError } from "@/describeError"
import { logger } from "@/logger"
import { pushDestination } from "@/store/pushRouting"
import { pushUnavailableReason } from "@/store/pushUnavailable"
import { type UUID, randomUUID } from "@/uuid"

/** Matches the channel the server names in each book request notification. */
const REQUESTS_CHANNEL = "requests"
const RECOMMENDATIONS_CHANNEL = "recommendations"
const INSTALL_ID_KEY = "push.installId"
/** Set when the reader chose app checks over Google push on this device. */
const PREFERS_INBOX_KEY = "push.prefersInbox"
/** How this install got notifications last time, for the background check. */
const DELIVERY_KEY = "push.delivery"
/** A broken Google Play setup can leave the token request hanging. */
const TOKEN_TIMEOUT_MS = 15_000

/**
 * How notifications reach this install:
 * - `push`: Google push.
 * - `inbox`: the app checks each server itself, because the reader chose it
 *   or Google push is unavailable here (`detail` says why).
 * - `off`: notifications are not allowed for the app.
 */
export type PushDelivery =
  | { kind: "push" }
  | { kind: "inbox"; chosen: boolean; detail?: string }
  | { kind: "off" }

/**
 * One id per install of the app. The server binds it to the account the app
 * is signed in to, so a switched account stops getting the last one's
 * notifications.
 */
async function getInstallId(): Promise<string> {
  const existing = await SecureStore.getItemAsync(INSTALL_ID_KEY)
  if (existing) return existing
  const created = randomUUID()
  await SecureStore.setItemAsync(INSTALL_ID_KEY, created)
  return created
}

/** The push token last fetched or reported, to tell a real rotation apart. */
let knownPushToken: string | null = null
let delivery: Promise<{ token: string | null; delivery: PushDelivery }> | null =
  null

async function ensureChannels() {
  await Notifications.setNotificationChannelAsync(REQUESTS_CHANNEL, {
    name: "Book requests",
    importance: Notifications.AndroidImportance.HIGH,
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
  })
  await Notifications.setNotificationChannelAsync(RECOMMENDATIONS_CHANNEL, {
    name: "New books in your series",
    importance: Notifications.AndroidImportance.DEFAULT,
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
  })
}

async function devicePushToken(): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const { data } = await Promise.race([
      Notifications.getDevicePushTokenAsync(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error("Google Play services did not answer"))
        }, TOKEN_TIMEOUT_MS)
      }),
    ])
    if (typeof data !== "string") throw new Error("No push token")
    return data
  } finally {
    clearTimeout(timer)
  }
}

async function resolveDelivery(): Promise<{
  token: string | null
  delivery: PushDelivery
}> {
  if (Platform.OS !== "android")
    return { token: null, delivery: { kind: "off" } }
  await ensureChannels()
  const { granted } = await Notifications.requestPermissionsAsync()
  if (!granted) return { token: null, delivery: { kind: "off" } }
  if ((await AsyncStorage.getItem(PREFERS_INBOX_KEY)) === "true") {
    return { token: null, delivery: { kind: "inbox", chosen: true } }
  }
  try {
    const token = await devicePushToken()
    knownPushToken = token
    return { token, delivery: { kind: "push" } }
  } catch (error) {
    const message = describeError(error)
    logger.info(
      `Google push is unavailable; the app checks instead: ${message}`,
    )
    return {
      token: null,
      delivery: {
        kind: "inbox",
        chosen: false,
        detail: pushUnavailableReason(message),
      },
    }
  }
}

/** How notifications reach this install, worked out once per launch. */
function currentDelivery() {
  delivery ??= resolveDelivery().then(async (result) => {
    await AsyncStorage.setItem(DELIVERY_KEY, result.delivery.kind)
    return result
  })
  return delivery
}

export async function getPushDelivery(): Promise<PushDelivery> {
  return (await currentDelivery()).delivery
}

async function accessToken(serverUuid: UUID) {
  return await SecureStore.getItemAsync(`server.${serverUuid}.token`)
}

/**
 * Tell one server which install this is, how to reach it, and the app's id
 * for that server. Called after signing in or switching accounts, and for
 * every server at start-up so a rotated token reaches them. Never throws.
 */
export async function registerForPush(server: {
  uuid: UUID
  baseUrl: string
}): Promise<void> {
  try {
    const token = await accessToken(server.uuid)
    if (!token) return
    const { token: pushToken } = await currentDelivery()
    const response = await fetch(new URL("/api/v2/devices", server.baseUrl), {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        installId: await getInstallId(),
        platform: "android",
        pushToken,
        appServerUuid: server.uuid,
      }),
    })
    // older servers have no device endpoint; nothing to register with
    if (!response.ok && response.status !== 404) {
      logger.warn(`Push registration failed with ${response.status}`)
    }
  } catch (error) {
    logger.warn(`Push registration failed: ${describeError(error)}`)
  }
}

/** Stop a server pushing to this install; call before forgetting its token. */
export async function unregisterFromPush(server: {
  uuid: UUID
  baseUrl: string
}): Promise<void> {
  try {
    const token = await accessToken(server.uuid)
    const installId = await SecureStore.getItemAsync(INSTALL_ID_KEY)
    if (!token || !installId) return
    await fetch(
      new URL(
        `/api/v2/devices/${encodeURIComponent(installId)}`,
        server.baseUrl,
      ),
      { method: "DELETE", headers: { Authorization: `Bearer ${token}` } },
    )
  } catch (error) {
    logger.warn(`Push unregistration failed: ${describeError(error)}`)
  }
}

export async function registerAllServersForPush(): Promise<void> {
  const servers = await getServers()
  for (const server of servers) {
    if (server.username) await registerForPush(server)
  }
}

/** Use app checks instead of Google push on this device, or go back. */
export async function setPrefersInbox(prefersInbox: boolean): Promise<void> {
  await AsyncStorage.setItem(PREFERS_INBOX_KEY, String(prefersInbox))
  delivery = null
  await registerAllServersForPush()
  await checkInbox()
}

type InboxPage = {
  notifications: {
    id: number
    title: string
    body: string
    data: Record<string, string>
    channel: string | null
  }[]
  cursor: number
}

let checking: Promise<void> | null = null

/**
 * Fetch and show the notifications each signed-in server holds for this
 * install, when it gets them by checking rather than Google push. Runs at
 * start-up, on returning to the app, and in the background. Never throws.
 */
export function checkInbox(): Promise<void> {
  checking ??= checkAllInboxes().finally(() => {
    checking = null
  })
  return checking
}

async function checkAllInboxes(): Promise<void> {
  try {
    if (Platform.OS !== "android") return
    if ((await AsyncStorage.getItem(DELIVERY_KEY)) !== "inbox") return
    if (!(await Notifications.getPermissionsAsync()).granted) return
    await ensureChannels()
    const installId = await getInstallId()
    for (const server of await getServers()) {
      if (!server.username) continue
      const token = await accessToken(server.uuid)
      if (!token) continue
      // Per account, so a switched account starts from now, not the last one's place.
      const cursorKey = `push.inbox.${server.uuid}.${server.username}`
      const after = await AsyncStorage.getItem(cursorKey)
      const url = new URL("/api/v2/notifications", server.baseUrl)
      url.searchParams.set("installId", installId)
      if (after) url.searchParams.set("after", after)
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
      })
      // older servers have no inbox
      if (!response.ok) continue
      const page = (await response.json()) as InboxPage
      for (const notification of page.notifications) {
        await Notifications.scheduleNotificationAsync({
          content: {
            title: notification.title,
            body: notification.body,
            data: { ...notification.data, serverUuid: server.uuid },
          },
          trigger: { channelId: notification.channel ?? REQUESTS_CHANNEL },
        })
      }
      await AsyncStorage.setItem(cursorKey, String(page.cursor))
    }
  } catch (error) {
    logger.warn(`Checking for notifications failed: ${describeError(error)}`)
  }
}

/**
 * Ask one server to send this install a test notification. Resolves to the
 * words for the reader.
 */
export async function sendTestNotification(server: {
  uuid: UUID
  baseUrl: string
}): Promise<string> {
  try {
    await registerForPush(server)
    const token = await accessToken(server.uuid)
    if (!token) return "Sign in to this server first."
    const response = await fetch(
      new URL(
        `/api/v2/devices/${encodeURIComponent(await getInstallId())}/test`,
        server.baseUrl,
      ),
      { method: "POST", headers: { Authorization: `Bearer ${token}` } },
    )
    if (response.status === 404) {
      return "This server can't send test notifications. Update the server."
    }
    if (!response.ok) return "The server could not send a test notification."
    const result = (await response.json()) as {
      via: "push" | "inbox" | "none"
      reason?: string
    }
    if (result.via === "inbox") {
      await checkInbox()
      return "Sent. It should appear now."
    }
    if (result.via === "push") {
      return "Sent by Google push. If nothing appears within a minute, turn on checking from the app."
    }
    return "Google push did not accept it. Turn on checking from the app."
  } catch (error) {
    return `Could not reach the server: ${describeError(error)}`
  }
}

// A notification that arrives while the app is open still shows.
Notifications.setNotificationHandler({
  handleNotification: () =>
    Promise.resolve({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
})

/**
 * Both destinations recheck visibility as the current signed-in account, on
 * the server the notification names (older ones: the first signed-in one).
 */
function openTappedNotification(
  response: Notifications.NotificationResponse | null,
) {
  const destination = pushDestination(
    response?.notification.request.content.data,
  )
  if (!destination) return
  // The last response outlives the tap; clear it so it opens once.
  Notifications.clearLastNotificationResponse()
  router.push(destination)
}

/**
 * Registers every signed-in server at start-up and whenever the push token
 * changes, checks the inbox on start and on returning to the app, and opens
 * the target a tapped notification is about.
 */
export function useRequestNotifications() {
  useEffect(() => {
    void registerAllServersForPush().then(checkInbox)
    void Notifications.getLastNotificationResponseAsync().then(
      openTappedNotification,
    )
    const tapped = Notifications.addNotificationResponseReceivedListener(
      openTappedNotification,
    )
    // Fetching the token reports it to this listener too, so only a token
    // that differs from the last one is a rotation worth registering.
    const rotated = Notifications.addPushTokenListener(({ data }) => {
      if (typeof data !== "string" || data === knownPushToken) return
      knownPushToken = data
      delivery = null
      void registerAllServersForPush()
    })
    const resumed = AppState.addEventListener("change", (state) => {
      if (state === "active") void checkInbox()
    })
    return () => {
      tapped.remove()
      rotated.remove()
      resumed.remove()
    }
  }, [])
}
