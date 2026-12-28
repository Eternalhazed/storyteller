import { Tabs } from "expo-router"
import {
  Activity,
  Compass,
  House,
  LibraryBig,
  ListOrdered,
} from "lucide-react-native"
import { Platform, Pressable, useWindowDimensions, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { useCSSVariable } from "uniwind"

import { ActivityProvider, useAttentionCount } from "@/components/HomeRequests"
import { useNavigationRailWidth } from "@/components/LibraryNavigation"
import { Text } from "@/components/ui/text"
import { useColorTheme } from "@/hooks/useColorTheme"

function BrowseTabs() {
  const { background, foreground } = useColorTheme()
  const muted = useCSSVariable("--color-muted-foreground") as string
  const border = useCSSVariable("--color-border") as string
  const accent = useCSSVariable("--color-accent") as string
  const count = useAttentionCount()
  const rail = useNavigationRailWidth()
  const { fontScale } = useWindowDimensions()
  const { bottom, top, left } = useSafeAreaInsets()
  return (
    <Tabs
      backBehavior="history"
      screenOptions={{
        freezeOnBlur: true,
        headerShown: true,
        headerStyle: { backgroundColor: background },
        headerTintColor: foreground,
        headerShadowVisible: false,
        sceneStyle: { backgroundColor: background },
        tabBarActiveTintColor: foreground,
        tabBarInactiveTintColor: muted,
        tabBarActiveBackgroundColor: accent,
        tabBarPosition: rail ? "left" : "bottom",
        ...(!rail &&
          Platform.OS === "android" && {
            tabBarButton: ({
              android_ripple: _ripple,
              ref: _ref,
              style,
              ...props
            }) => (
              <Pressable
                {...props}
                style={({ pressed }) => [style, pressed && { opacity: 0.65 }]}
              />
            ),
          }),
        tabBarVariant: rail ? "material" : "uikit",
        tabBarLabelPosition: "below-icon",
        tabBarStyle: rail
          ? {
              width: rail + left,
              paddingTop: top + 12,
              paddingLeft: left + 4,
              paddingRight: 4,
              backgroundColor: background,
              borderRightColor: border,
            }
          : {
              backgroundColor: background,
              // The navigator pads the inside of this surface for system keys.
              height: 56 + Math.ceil(16 * Math.max(0, fontScale - 1)) + bottom,
              borderTopColor: border,
            },
        tabBarItemStyle: rail
          ? { height: 68, borderRadius: 12, marginBottom: 6 }
          : {
              marginHorizontal: 2,
              marginVertical: 2,
              borderRadius: 10,
            },
        tabBarLabelStyle: { fontSize: rail ? 13 : 11, fontWeight: "600" },
        tabBarHideOnKeyboard: !rail,
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: "Home",
          headerShown: false,
          tabBarIcon: ({ color }) => <House color={color} size={23} />,
        }}
      />
      <Tabs.Screen
        name="library"
        options={{
          title: "Library",
          headerShown: false,
          tabBarIcon: ({ color }) => <LibraryBig color={color} size={23} />,
        }}
      />
      <Tabs.Screen
        name="series/index"
        options={{
          title: "Series",
          tabBarIcon: ({ color }) => <ListOrdered color={color} size={23} />,
        }}
      />
      <Tabs.Screen
        name="recommendations/index"
        options={{
          title: "Discover",
          tabBarIcon: ({ color }) => <Compass color={color} size={23} />,
        }}
      />
      <Tabs.Screen
        name="activity"
        options={{
          title: "Activity",
          headerTitle: "Book activity",
          tabBarIconStyle: { width: 56 },
          tabBarIcon: ({ color }) => (
            <View className="flex-row items-center gap-1">
              <Activity color={color} size={23} />
              {count > 0 && (
                <Text
                  className="bg-primary text-primary-foreground min-w-5 rounded-full px-1 text-center text-xs leading-5 font-semibold"
                  maxFontSizeMultiplier={1}
                >
                  {count > 99 ? "99+" : count}
                </Text>
              )}
            </View>
          ),
          tabBarAccessibilityLabel: count
            ? `Activity, ${count} ${count === 1 ? "book needs" : "books need"} attention`
            : "Activity",
        }}
      />
    </Tabs>
  )
}

export default function MainLayout() {
  return (
    <ActivityProvider>
      <BrowseTabs />
    </ActivityProvider>
  )
}
