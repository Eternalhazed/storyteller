import { Map as MapIcon } from "lucide-react-native"
import { useEffect, useState } from "react"

import { BookMapViewer } from "@/components/BookMapViewer"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import ReadiumModule, {
  type BookMap,
} from "@/modules/readium/src/ReadiumModule"
import { type UUID } from "@/uuid"

export function BookMapsItem({ bookUuid }: { bookUuid: UUID }) {
  const [maps, setMaps] = useState<BookMap[]>([])
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let active = true
    void ReadiumModule.getBookMaps(bookUuid).then(
      (found) => {
        if (active && found.length) setMaps(found)
      },
      () => {
        if (active) console.warn("Could not check this edition for maps")
      },
    )
    return () => {
      active = false
    }
  }, [bookUuid])

  if (!maps.length) return null
  return (
    <>
      <Button
        accessibilityLabel="Open maps"
        variant="ghost"
        size="icon"
        onPress={() => setOpen(true)}
      >
        <Icon as={MapIcon} size={24} />
      </Button>
      {open && (
        <BookMapViewer
          bookUuid={bookUuid}
          maps={maps}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}
