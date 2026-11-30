import { router } from "expo-router"
import { TableOfContentsIcon } from "lucide-react-native"

import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { useAppSelector } from "@/store/appState"
import {
  getCurrentlyPlayingBookUuid,
  getCurrentlyPlayingFormat,
} from "@/store/selectors/bookshelfSelectors"

interface Props {
  mode: "text" | "audio"
}

export function NavigationItem({ mode }: Props) {
  const bookUuid = useAppSelector(getCurrentlyPlayingBookUuid)
  const format = useAppSelector(getCurrentlyPlayingFormat) ?? "readaloud"

  return (
    <Button
      accessibilityLabel="Open contents"
      variant="ghost"
      size="icon"
      disabled={!bookUuid}
      onPress={() => {
        if (!bookUuid) return

        router.push({
          pathname: "/navigation-menu/toc",
          params: { uuid: bookUuid, format, mode },
        })
      }}
    >
      <Icon as={TableOfContentsIcon} size={24} />
    </Button>
  )
}
