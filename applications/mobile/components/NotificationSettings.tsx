import { useEffect, useState } from "react"
import { Linking, View } from "react-native"

import {
  type PushDelivery,
  getPushDelivery,
  sendTestNotification,
  setPrefersInbox,
} from "@/pushNotifications"
import { type UUID } from "@/uuid"

import { Button } from "./ui/button"
import { Switch } from "./ui/switch"
import { Text } from "./ui/text"

type Props = {
  servers: readonly { uuid: UUID; baseUrl: string; username: string | null }[]
}

function describeDelivery(delivery: PushDelivery): string {
  switch (delivery.kind) {
    case "push":
      return "Google push delivers notifications to this device."
    case "inbox":
      return delivery.chosen
        ? "The app checks for notifications about every 15 minutes, and whenever you open it."
        : "Google push isn't working on this device, so the app checks for notifications about every 15 minutes, and whenever you open it."
    case "off":
      return "Notifications are turned off for Storyteller on this device."
  }
}

/** How notifications reach this device, a way to change it, and a test. */
export function NotificationSettings({ servers }: Props) {
  const [delivery, setDelivery] = useState<PushDelivery | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const signedIn = servers.filter((server) => server.username)

  useEffect(() => {
    let current = true
    void getPushDelivery().then((value) => {
      if (current) setDelivery(value)
    })
    return () => {
      current = false
    }
  }, [])

  if (!delivery || !signedIn.length) return null
  const canChoose =
    delivery.kind === "push" || (delivery.kind === "inbox" && delivery.chosen)

  return (
    <View className="mt-8">
      <Text variant="h2">Notifications</Text>
      <Text variant="p" className="text-sm">
        {describeDelivery(delivery)}
      </Text>
      {delivery.kind === "inbox" && delivery.detail && (
        <Text className="text-muted-foreground mt-1 text-xs">
          {delivery.detail}
        </Text>
      )}
      {delivery.kind === "off" && (
        <Button
          variant="secondary"
          size="flex"
          className="my-2"
          onPress={() => void Linking.openSettings()}
        >
          <Text>Open Android settings</Text>
        </Button>
      )}
      {canChoose && (
        <View className="my-3 w-full flex-row items-center justify-between gap-4">
          <Text maxFontSizeMultiplier={1} className="flex-1 text-lg">
            Check from the app instead of Google push
          </Text>
          <Switch
            accessibilityLabel="Check for notifications from the app instead of Google push"
            disabled={busy}
            checked={delivery.kind === "inbox"}
            onCheckedChange={(value) => {
              setBusy(true)
              setResult(null)
              void setPrefersInbox(value)
                .then(getPushDelivery)
                .then(setDelivery)
                .finally(() => {
                  setBusy(false)
                })
            }}
          />
        </View>
      )}
      {delivery.kind !== "off" &&
        signedIn.map((server) => (
          <Button
            key={server.uuid}
            variant="secondary"
            size="flex"
            className="my-2"
            disabled={busy}
            onPress={() => {
              setBusy(true)
              setResult(null)
              void sendTestNotification(server)
                .then(setResult)
                .finally(() => {
                  setBusy(false)
                })
            }}
          >
            <Text>
              {signedIn.length > 1
                ? `Send a test notification from ${new URL(server.baseUrl).hostname}`
                : "Send a test notification"}
            </Text>
          </Button>
        ))}
      {result && (
        <Text accessibilityLiveRegion="polite" className="text-sm">
          {result}
        </Text>
      )}
    </View>
  )
}
