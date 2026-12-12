import { skipToken } from "@reduxjs/toolkit/query"
import { Tabs, router, useGlobalSearchParams } from "expo-router"
import {
  Bookmark,
  Highlighter,
  ListTree,
  ScanSearch,
  Search,
} from "lucide-react-native"
import { Platform, View } from "react-native"
import { useCSSVariable } from "uniwind"

import { NavigationReturnControl } from "@/components/toolbarItems/navigation/NavigationReturnControl"
import {
  readerFormSheetGrabberHeight,
  readerFormSheetTabBarHeight,
  useReaderFormSheetBottomInset,
  useReaderFormSheetHeight,
} from "@/components/toolbarItems/readerFormSheetLayout"
import { Icon } from "@/components/ui/icon"
import { useGetBookXrayQuery } from "@/store/localApi"
import { canUseXray } from "@/store/xrayBoundary"
import { type UUID } from "@/uuid"

type NavigationMenuParams = {
  uuid?: UUID
  format?: "readaloud" | "ebook" | "audiobook"
  mode?: "text" | "audio"
}

export default function NavigationMenuLayout() {
  const params = useGlobalSearchParams<NavigationMenuParams>()
  const height = useReaderFormSheetHeight()
  const bottomInset = useReaderFormSheetBottomInset()
  const background = useCSSVariable("--color-background") as string
  const border = useCSSVariable("--color-border") as string
  const primary = useCSSVariable("--color-primary") as string
  const mutedForeground = useCSSVariable("--color-muted-foreground") as string
  const { data: xray } = useGetBookXrayQuery(
    params.uuid ? { bookUuid: params.uuid } : skipToken,
  )
  const hasXray = canUseXray({
    xray,
    format: params.format ?? "readaloud",
    mode: params.mode ?? "text",
  })

  const hasSearch =
    Platform.OS === "android" &&
    params.mode !== "audio" &&
    (params.format === "ebook" || params.format === "readaloud")
  const navigateToTab =
    (name: "toc" | "bookmarks" | "highlights" | "xray" | "search") =>
    (event: { preventDefault: () => void }) => {
      event.preventDefault()
      router.navigate({ pathname: `/navigation-menu/${name}`, params })
    }

  return (
    <View
      className="bg-background overflow-hidden"
      style={{ height, marginBottom: -bottomInset }}
    >
      <View
        className="items-center justify-center"
        style={{ height: readerFormSheetGrabberHeight }}
      >
        <View className="bg-muted-foreground/40 h-1 w-12 rounded-full" />
      </View>
      {params.uuid && params.format && (
        <NavigationReturnControl
          bookUuid={params.uuid}
          format={params.format}
          surface={params.mode ?? "text"}
          placement="menu"
          onContinue={() => router.dismiss()}
        />
      )}
      <View className="flex-1">
        <Tabs
          safeAreaInsets={{ bottom: 0 }}
          backBehavior="none"
          screenOptions={{
            headerShown: false,
            tabBarPosition: "top",
            tabBarShowLabel: true,
            tabBarActiveTintColor: primary,
            tabBarInactiveTintColor: mutedForeground,
            tabBarStyle: {
              backgroundColor: background,
              borderBottomColor: border,
              borderBottomWidth: 1,
              borderTopWidth: 0,
              elevation: 0,
              height: readerFormSheetTabBarHeight,
              paddingTop: 0,
              shadowOpacity: 0,
            },
            tabBarItemStyle: {
              height: readerFormSheetTabBarHeight,
              paddingBottom: 5,
              paddingTop: 4,
            },
            tabBarIconStyle: {
              height: 20,
              marginBottom: 1,
              marginTop: 0,
            },
            tabBarLabelStyle: {
              fontSize: 12,
              fontWeight: "700",
              lineHeight: 14,
            },
          }}
        >
          <Tabs.Screen
            name="toc"
            listeners={{ tabPress: navigateToTab("toc") }}
            options={{
              title: "Contents",
              tabBarIcon: ({ color, focused }) => (
                <Icon
                  as={ListTree}
                  color={color}
                  size={focused ? 20 : 19}
                  strokeWidth={focused ? 2.5 : 2}
                />
              ),
            }}
          />
          <Tabs.Screen
            name="bookmarks"
            listeners={{ tabPress: navigateToTab("bookmarks") }}
            options={{
              title: "Bookmarks",
              tabBarIcon: ({ color, focused }) => (
                <Icon
                  as={Bookmark}
                  color={color}
                  size={focused ? 20 : 19}
                  strokeWidth={focused ? 2.5 : 2}
                />
              ),
            }}
          />
          <Tabs.Screen
            name="highlights"
            listeners={{ tabPress: navigateToTab("highlights") }}
            options={{
              title: "Highlights",
              tabBarIcon: ({ color, focused }) => (
                <Icon
                  as={Highlighter}
                  color={color}
                  size={focused ? 20 : 19}
                  strokeWidth={focused ? 2.5 : 2}
                />
              ),
            }}
          />
          <Tabs.Screen
            name="search"
            listeners={{ tabPress: navigateToTab("search") }}
            options={{
              title: "Find",
              ...(hasSearch ? {} : { href: null }),
              tabBarAccessibilityLabel: "Find in book",
              tabBarIcon: ({ color, focused }) => (
                <Icon
                  as={Search}
                  color={color}
                  size={focused ? 20 : 19}
                  strokeWidth={focused ? 2.5 : 2}
                />
              ),
            }}
          />
          <Tabs.Screen
            name="xray"
            listeners={{ tabPress: navigateToTab("xray") }}
            options={{
              title: "X-Ray",
              ...(hasXray ? {} : { href: null }),
              tabBarAccessibilityLabel: "X-Ray",
              tabBarIcon: ({ color, focused }) => (
                <Icon
                  as={ScanSearch}
                  color={color}
                  size={focused ? 20 : 19}
                  strokeWidth={focused ? 2.5 : 2}
                />
              ),
            }}
          />
        </Tabs>
      </View>
    </View>
  )
}
