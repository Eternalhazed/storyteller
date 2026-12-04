import * as WebBrowser from "expo-web-browser"
import { ExternalLink } from "lucide-react-native"
import { Alert, View } from "react-native"

import { logger } from "@/logger"
import { type BookLinkInput, buildBookLinks } from "@/store/bookLinks"

import { Button } from "./ui/button"
import { Icon } from "./ui/icon"
import { Text } from "./ui/text"

export function BookMoreLinks(book: BookLinkInput) {
  const links = buildBookLinks(book)
  if (!links.length) return null

  return (
    <View className="gap-2">
      <Text variant="h4">More about this book</Text>
      <View className="border-border bg-border gap-px overflow-hidden rounded-lg border">
        {links.map(({ label, subtitle, url }) => (
          <Button
            key={label}
            accessibilityRole="link"
            accessibilityHint="Opens in the in-app browser"
            variant="ghost"
            size="flex"
            className="bg-background min-h-12 justify-between rounded-none"
            onPress={async () => {
              try {
                await WebBrowser.openBrowserAsync(url)
              } catch {
                logger.error(`Failed to open ${label}`)
                Alert.alert(
                  "Could not open link",
                  "Check that a browser can open web links, then try again.",
                )
              }
            }}
          >
            <View className="flex-1">
              <Text className="text-primary">{label}</Text>
              {subtitle && (
                <Text className="text-muted-foreground text-sm">
                  {subtitle}
                </Text>
              )}
            </View>
            <Icon
              as={ExternalLink}
              size={16}
              className="text-muted-foreground"
            />
          </Button>
        ))}
      </View>
    </View>
  )
}
