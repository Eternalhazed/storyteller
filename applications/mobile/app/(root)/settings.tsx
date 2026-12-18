import Constants from "expo-constants"
import { Link } from "expo-router"
import {
  BookOpenIcon,
  Check,
  BugIcon,
  ExternalLinkIcon,
  PlusIcon,
} from "lucide-react-native"
import { Fragment, type ReactNode } from "react"
import { Alert, Pressable, View } from "react-native"
import { ScrollView } from "react-native-gesture-handler"

import { useNavigationPosition } from "@/components/LibraryNavigation"
import { LoadingView } from "@/components/LoadingView"
import { LoginButton } from "@/components/LoginButton"
import { MiniPlayerWidget } from "@/components/MiniPlayerWidget"
import { NotificationSettings } from "@/components/NotificationSettings"
import { ReadingSettings } from "@/components/ReadingSettings"
import { RequestsSettingsLink } from "@/components/RequestEntryActions"
import { ScreenBackButton } from "@/components/ScreenBackButton"
import { ButtonGroup, ButtonGroupButton } from "@/components/ui/ButtonGroup"
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { Text } from "@/components/ui/text"
import { DiscordIcon } from "@/icons/DiscordIcon"
import {
  type FinishPromptPreferences,
  type ShortlistPreferences,
} from "@/database/preferencesTypes"
import { usesSystemHeader } from "@/lib/nativeChrome"
import { cn } from "@/lib/utils"
import {
  useDeleteServerMutation,
  useGetGlobalPreferencesQuery,
  useListServersQuery,
  useUpdateGlobalPreferenceMutation,
} from "@/store/localApi"

const navigationOptions = [
  { value: "auto", label: "Automatic" },
  { value: "bottom", label: "Bottom" },
  { value: "left", label: "Left" },
] as const

function Setting({
  title,
  summary,
  children,
}: {
  title: string
  summary?: string | undefined
  children: ReactNode
}) {
  return (
    <AccordionItem value={title}>
      <AccordionTrigger className="min-h-12 items-center gap-2 py-3 sm:min-h-[52px]">
        <View className="min-w-0 flex-1 flex-row flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <Text>{title}</Text>
          {summary && (
            <Text className="text-muted-foreground text-sm">{summary}</Text>
          )}
        </View>
      </AccordionTrigger>
      <AccordionContent className="gap-3 pt-2">{children}</AccordionContent>
    </AccordionItem>
  )
}

export default function Settings() {
  const { data: servers } = useListServersQuery()
  const [deleteServer] = useDeleteServerMutation()
  const [updatePreference] = useUpdateGlobalPreferenceMutation()
  const { data: preferences } = useGetGlobalPreferencesQuery()
  const navigation = useNavigationPosition()

  if (!preferences) return <LoadingView />

  const accounts = (
    <>
      <View>
        {servers?.map((server) => {
          const serverUrl = new URL(server.baseUrl)
          const homepageUrl = new URL("/", serverUrl.origin)

          return (
            <Fragment key={server.uuid}>
              <Text>{server.username ? "Logged in" : "Logging in"} to:</Text>
              <Link className="mb-2" href={homepageUrl.toString()}>
                <Text className="text-link">{serverUrl.hostname}</Text>
              </Link>
              <View>
                {server.username ? (
                  <>
                    <Text>Logged in as:</Text>
                    <Text>{server.username}</Text>
                    <LoginButton
                      serverUrl={homepageUrl.toString()}
                      serverUuid={server.uuid}
                      switchAccount
                    />
                    <RequestsSettingsLink serverUuid={server.uuid} />
                    <Button
                      accessibilityLabel={`Log out of ${serverUrl.hostname}`}
                      variant="secondary"
                      className="my-2"
                      size="flex"
                      onPress={() => {
                        deleteServer({ uuid: server.uuid })
                      }}
                    >
                      <Text>Log out</Text>
                    </Button>
                  </>
                ) : (
                  <LoginButton
                    serverUrl={homepageUrl.toString()}
                    serverUuid={server.uuid}
                  />
                )}
              </View>
            </Fragment>
          )
        })}
      </View>
      <Link href="/server" asChild>
        <Button
          accessibilityLabel="Add server"
          variant="ghost"
          size="flex"
          onPress={() => {}}
        >
          <Icon as={PlusIcon} />
          <Text>Add server</Text>
        </Button>
      </Link>
    </>
  )

  const navigationPosition = (
    <>
      <View className="border-border bg-secondary flex-row rounded-xl border p-1">
        {navigationOptions.map(({ value, label }) => {
          const selected = value === navigation.value
          return (
            <Pressable
              key={value}
              accessibilityRole="radio"
              accessibilityState={{
                checked: selected,
                disabled: !navigation.ready,
              }}
              disabled={!navigation.ready}
              onPress={() =>
                void navigation
                  .setValue(value)
                  .catch(() =>
                    Alert.alert("Could not save navigation position"),
                  )
              }
              className={cn(
                "min-h-12 min-w-0 flex-1 flex-row items-center justify-center gap-1 rounded-lg px-1 active:opacity-70",
                selected && "bg-background",
              )}
            >
              {selected && (
                <Icon
                  as={Check}
                  size={16}
                  className="text-foreground hidden sm:flex"
                />
              )}
              <Text
                className={cn(
                  "shrink text-center text-sm",
                  selected ? "font-bold" : "text-secondary-foreground",
                )}
              >
                {label}
              </Text>
            </Pressable>
          )
        })}
      </View>
      <Text className="text-muted-foreground text-sm">
        Automatic uses the left side on wide screens. Tabs always move to the
        bottom if the window is too small.
      </Text>
    </>
  )

  const rewind = (
    <>
      <Text className="text-sm">
        Storyteller can automatically rewind a few seconds after long breaks (a
        pause greater than five minutes) or audio interruptions (phone calls,
        voice assistants, navigation, etc.).
      </Text>
      <View className="my-3 w-full flex-row items-center gap-10">
        <Text maxFontSizeMultiplier={1} className="text-lg">
          Enabled
        </Text>
        <Switch
          accessibilityLabel="Automatic rewind enabled"
          checked={preferences.automaticRewind.enabled}
          onCheckedChange={(value) =>
            updatePreference({
              name: "automaticRewind",
              value: {
                ...preferences.automaticRewind,
                enabled: value,
              },
            })
          }
        />
      </View>
      <View className="my-3 w-full gap-2">
        <View className="w-full flex-row items-center justify-between gap-4">
          <Text maxFontSizeMultiplier={1} className="text-lg">
            Long break
          </Text>
          <Text maxFontSizeMultiplier={1} className="shrink-0 text-sm">
            {preferences.automaticRewind.afterBreak}s
          </Text>
        </View>
        <Slider
          accessibilityLabel="Automatic rewind after long break"
          disabled={!preferences.automaticRewind.enabled}
          className="w-full"
          start={1}
          stop={30}
          step={1}
          value={preferences.automaticRewind.afterBreak}
          onValueChange={(value) => {
            updatePreference({
              name: "automaticRewind",
              value: {
                ...preferences.automaticRewind,
                // Rounding to hundredths to account for floating point errors
                afterBreak: Math.round(value * 100) / 100,
              },
            })
          }}
        />
      </View>
      <View className="my-3 w-full gap-2">
        <View className="w-full flex-row items-center justify-between gap-4">
          <Text maxFontSizeMultiplier={1} className="text-lg">
            Interruption
          </Text>
          <Text maxFontSizeMultiplier={1} className="shrink-0 text-sm">
            {preferences.automaticRewind.afterInterruption}s
          </Text>
        </View>
        <Slider
          accessibilityLabel="Automatic rewind after interruption"
          disabled={!preferences.automaticRewind.enabled}
          className="w-full"
          start={1}
          stop={30}
          step={1}
          value={preferences.automaticRewind.afterInterruption}
          onValueChange={(value) => {
            updatePreference({
              name: "automaticRewind",
              value: {
                ...preferences.automaticRewind,
                // Rounding to hundredths to account for floating point errors
                afterInterruption: Math.round(value * 100) / 100,
              },
            })
          }}
        />
      </View>
    </>
  )

  return (
    <View className="px-safe-or-4 sm:px-safe-or-6 flex-1">
      <ScreenBackButton />
      <ScrollView
        className="w-full"
        contentContainerClassName="pt-4 pb-40"
        contentInsetAdjustmentBehavior={
          usesSystemHeader ? "automatic" : "never"
        }
      >
        <Text variant="h3">Reading</Text>
        <Accordion type="multiple" collapsible>
          <Setting
            title="Reading appearance"
            summary={preferences.typography.fontFamily}
          >
            <ReadingSettings />
          </Setting>
          <Setting title="Finishing books">
            <Text className="text-lg">When a book looks finished</Text>
            <ButtonGroup
              value={preferences.finishPrompt.mode}
              onChange={(mode: FinishPromptPreferences["mode"]) =>
                updatePreference({
                  name: "finishPrompt",
                  value: { ...preferences.finishPrompt, mode },
                })
              }
            >
              <ButtonGroupButton
                accessibilityLabel="Ask before marking a book as read"
                value="ask"
                size="flex"
              >
                <Text>Ask</Text>
              </ButtonGroupButton>
              <ButtonGroupButton
                accessibilityLabel="Automatically mark books as read"
                value="automatic"
                size="flex"
              >
                <Text>Automatically</Text>
              </ButtonGroupButton>
              <ButtonGroupButton
                accessibilityLabel="Turn off finish detection"
                value="off"
                size="flex"
              >
                <Text>Off</Text>
              </ButtonGroupButton>
            </ButtonGroup>
            <Text className="mt-2 text-lg">Finish threshold</Text>
            <ButtonGroup
              value={preferences.finishPrompt.threshold}
              onChange={(threshold: number) =>
                updatePreference({
                  name: "finishPrompt",
                  value: { ...preferences.finishPrompt, threshold },
                })
              }
            >
              {[0.9, 0.95, 0.98].map((threshold) => (
                <ButtonGroupButton
                  key={threshold}
                  accessibilityLabel={`Finish at ${Math.round(threshold * 100)} percent`}
                  value={threshold}
                  size="flex"
                >
                  <Text>{Math.round(threshold * 100)}%</Text>
                </ButtonGroupButton>
              ))}
            </ButtonGroup>
            <Text className="text-muted-foreground text-sm">
              Audio can also count as finished in the last 10 minutes.
            </Text>
            <View className="my-3 w-full flex-row items-center justify-between gap-4">
              <Text className="min-w-0 flex-1 text-lg">
                Mark books as Reading when I start them
              </Text>
              <Switch
                accessibilityLabel="Mark books as Reading when I start them"
                checked={preferences.finishPrompt.autoStartReading}
                onCheckedChange={(autoStartReading) =>
                  updatePreference({
                    name: "finishPrompt",
                    value: { ...preferences.finishPrompt, autoStartReading },
                  })
                }
              />
            </View>
          </Setting>
        </Accordion>
        <Text variant="h3" className="mt-6 sm:mt-8">
          Listening
        </Text>
        <Accordion type="multiple" collapsible>
          <Setting
            title="Automatic rewind"
            summary={preferences.automaticRewind.enabled ? "On" : "Off"}
          >
            {rewind}
          </Setting>
        </Accordion>
        <Text variant="h3" className="mt-6 sm:mt-8">
          Library &amp; navigation
        </Text>
        <Accordion type="multiple" collapsible>
          <Setting
            title="Navigation position"
            summary={
              navigationOptions.find(
                (option) => option.value === navigation.value,
              )?.label
            }
          >
            {navigationPosition}
          </Setting>
          <Setting title="Home &amp; Shortlist">
            <Text className="text-lg">
              Remove a book from the Shortlist when I
            </Text>
            <ButtonGroup
              value={preferences.shortlist.removeWhen}
              onChange={(removeWhen: ShortlistPreferences["removeWhen"]) =>
                updatePreference({
                  name: "shortlist",
                  value: { ...preferences.shortlist, removeWhen },
                })
              }
            >
              <ButtonGroupButton
                accessibilityLabel="Remove from Shortlist when I start it"
                value="started"
                size="flex"
              >
                <Text>Start it</Text>
              </ButtonGroupButton>
              <ButtonGroupButton
                accessibilityLabel="Remove from Shortlist when I finish it"
                value="finished"
                size="flex"
              >
                <Text>Finish it</Text>
              </ButtonGroupButton>
            </ButtonGroup>
            <View className="w-full flex-row items-center justify-between gap-4">
              <Text className="flex-1">Show series position on Home</Text>
              <Switch
                accessibilityLabel="Show series position on Home"
                checked={preferences.home.showSeriesPosition !== false}
                onCheckedChange={(showSeriesPosition) =>
                  updatePreference({
                    name: "home",
                    value: { ...preferences.home, showSeriesPosition },
                  })
                }
              />
            </View>
          </Setting>
        </Accordion>
        <Text variant="h3" className="mt-6 sm:mt-8">
          Account &amp; notifications
        </Text>
        <Accordion type="multiple" collapsible>
          <Setting title="Accounts &amp; servers">{accounts}</Setting>
          {servers?.some((server) => server.username) && (
            <Setting title="Notifications">
              <NotificationSettings servers={servers} />
            </Setting>
          )}
        </Accordion>
        <Text variant="h3" className="mt-6 sm:mt-8">
          About &amp; support
        </Text>
        <Accordion type="multiple" collapsible>
          <Setting title="Diagnostics">
            <Button
              accessibilityLabel={
                preferences.logLevel === "debug"
                  ? "Disable debug logging"
                  : "Enable debug logging"
              }
              variant="secondary"
              size="flex"
              onPress={() => {
                updatePreference({
                  name: "logLevel",
                  value:
                    preferences.logLevel === "debug"
                      ? __DEV__
                        ? "info"
                        : "error"
                      : "debug",
                })
              }}
            >
              <Text>
                {preferences.logLevel === "debug" ? "Disable" : "Enable"} debug
                logging
              </Text>
            </Button>
            <Link href="/log" asChild>
              <Button
                accessibilityLabel="View logs"
                size="flex"
                variant="ghost"
              >
                <Text>View logs</Text>
              </Button>
            </Link>
          </Setting>
          <Setting
            title="About Storyteller"
            summary={Constants.expoConfig?.version}
          >
            <View className="gap-3">
              <View className="flex-row items-center justify-start gap-2 rounded-lg">
                <Icon
                  as={BookOpenIcon}
                  size={20}
                  className="text-foreground/50"
                />
                <Link
                  href="https://storyteller-platform.dev/"
                  className="ml-1 text-base"
                >
                  <Text>Documentation</Text>
                </Link>
                <Icon
                  as={ExternalLinkIcon}
                  size={14}
                  className="text-muted-foreground"
                />
              </View>

              <View className="flex-row items-center justify-start gap-2 rounded-lg">
                <Icon as={BugIcon} size={20} className="text-orange-500" />
                <Link
                  href="https://gitlab.com/storyteller-platform/storyteller/-/issues/new?type=ISSUE"
                  className="ml-1 text-base"
                >
                  <Text>Report an issue</Text>
                </Link>
                <Icon
                  as={ExternalLinkIcon}
                  size={14}
                  className="text-muted-foreground"
                />
              </View>

              <View className="flex-row items-center justify-start gap-2 rounded-lg">
                <DiscordIcon size={20} />
                <Link
                  href="https://discord.gg/KhSvFqcrza"
                  className="text-base"
                >
                  <Text>Join us on Discord</Text>
                </Link>
                <Icon
                  as={ExternalLinkIcon}
                  size={14}
                  className="text-muted-foreground"
                />
              </View>
            </View>
          </Setting>
        </Accordion>
      </ScrollView>
      <MiniPlayerWidget />
    </View>
  )
}
