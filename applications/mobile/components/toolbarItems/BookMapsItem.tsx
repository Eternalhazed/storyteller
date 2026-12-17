import { Map as MapIcon } from "lucide-react-native"
import { useState } from "react"

import { BookMapViewer } from "@/components/BookMapViewer"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { useGetBookMapsQuery } from "@/store/localApi"
import { type UUID } from "@/uuid"

export function BookMapsItem({ bookUuid }: { bookUuid: UUID }) {
  const { currentData: maps } = useGetBookMapsQuery({ bookUuid })
  const [open, setOpen] = useState(false)

  if (!maps?.length) return null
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
