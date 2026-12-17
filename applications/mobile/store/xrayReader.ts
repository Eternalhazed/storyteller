import { type RefObject } from "react"

import {
  type EPUBViewRef,
  type ReadiumLocator,
} from "@/modules/readium/src/Readium.types"
import { type UUID } from "@/uuid"

type Reader = {
  bookUuid: UUID
  format: "readaloud" | "ebook"
  ref: RefObject<Pick<EPUBViewRef, "getBookmarkPage"> | null>
}

// The navigation sheet lives on a separate route from the mounted EPUB.
let reader: Reader | null = null

export function registerXrayReader(current: Reader) {
  reader = current
  return () => {
    if (reader === current) reader = null
  }
}

export async function measureXrayPage(
  bookUuid: UUID | undefined,
  format: Reader["format"] | "audiobook" | undefined,
): Promise<ReadiumLocator | null> {
  const source = reader
  const view = source?.ref.current
  if (
    !source ||
    !view ||
    source.bookUuid !== bookUuid ||
    source.format !== format
  )
    return null

  // Replacing the native view can reject the bridge call or deliver it late.
  const page = await view.getBookmarkPage().catch(() => null)
  return reader === source && view === source.ref.current
    ? (page?.locator ?? null)
    : null
}
