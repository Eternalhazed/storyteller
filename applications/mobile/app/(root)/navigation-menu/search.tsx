import { router, useLocalSearchParams } from "expo-router"
import { Platform } from "react-native"

import { FindInBook } from "@/components/toolbarItems/navigation/FindInBook"
import { type UUID } from "@/uuid"

type Params = {
  uuid?: UUID
  format?: "ebook" | "readaloud" | "audiobook"
  mode?: "text" | "audio"
  query?: string
}

export default function SearchScreen() {
  const { uuid, format, mode, query } = useLocalSearchParams<Params>()
  if (
    !uuid ||
    (format !== "ebook" && format !== "readaloud") ||
    mode === "audio" ||
    Platform.OS !== "android"
  )
    return null
  return (
    <FindInBook
      bookUuid={uuid}
      format={format}
      initialQuery={typeof query === "string" ? query : undefined}
      onClose={() => router.dismiss()}
    />
  )
}
