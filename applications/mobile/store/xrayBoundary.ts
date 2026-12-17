import {
  type Xray,
  chapterIndexForHref,
  chapterIndexOf,
  ordinalOfFragment,
} from "@storyteller/xray/view"

import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"

export type XraySnapshot = {
  chapterIndex: number
  source: "page" | "sentence" | "previous" | "audio"
  start: number
  boundary: number
}

function sentenceAtFragment(
  xray: Xray,
  locator: ReadiumLocator,
  chapterIndex: number,
) {
  for (const fragment of locator.locations?.fragments ?? []) {
    const ordinal = ordinalOfFragment(xray, fragment)
    if (ordinal === null) continue
    if (chapterIndexOf(xray, ordinal) !== chapterIndex) return null
    return ordinal
  }
  return null
}

/** Readium and the index both count non-whitespace UTF-16 code units. */
function locate(
  xray: Xray,
  locator: ReadiumLocator,
  mode: "text" | "audio",
): XraySnapshot | null {
  const chapterIndex = chapterIndexForHref(xray, locator.href)
  const chapter = xray.chapters[chapterIndex]
  if (!chapter?.lengths.length) return null
  const { textStart, textEnd, textLength } = locator.locations ?? {}
  if (mode === "text" && textEnd !== undefined) {
    if (
      textStart === undefined ||
      textLength === undefined ||
      !Number.isSafeInteger(textStart) ||
      !Number.isSafeInteger(textEnd) ||
      !Number.isSafeInteger(textLength) ||
      textStart < 0 ||
      textStart >= textEnd ||
      textEnd > textLength
    )
      return null

    let offset = 0
    let start = chapter.start
    let boundary = chapter.start - 1
    for (const length of chapter.lengths) {
      offset += length
      if (offset <= textStart) start++
      // The excerpt and its facts can give away the unseen end of a sentence.
      if (offset <= textEnd) boundary++
    }
    if (offset === textLength)
      return { chapterIndex, start, boundary, source: "page" }
  }

  // Different text (e.g. footnotes) invalidates offsets, not exact span ids.
  const sentence = sentenceAtFragment(xray, locator, chapterIndex)
  if (mode === "audio") {
    return sentence === null
      ? null
      : {
          chapterIndex,
          start: Math.max(0, sentence - 39),
          boundary: sentence,
          source: "audio",
        }
  }
  if (sentence !== null)
    return {
      chapterIndex,
      start: sentence,
      boundary: sentence,
      source: "sentence",
    }
  return {
    chapterIndex,
    start: chapter.start,
    boundary: chapter.start - 1,
    source: "previous",
  }
}

/** A preview or an All mentions link can restrict knowledge, never extend it. */
export function getXraySnapshot({
  xray,
  locator,
  mode,
  previewAnchor,
  selectionBoundary,
}: {
  xray: Xray
  locator: ReadiumLocator | null | undefined
  mode: "text" | "audio"
  previewAnchor?: ReadiumLocator | undefined
  selectionBoundary?: number | undefined
}): XraySnapshot | null {
  if (!locator) return null
  const page = locate(xray, locator, mode)
  if (!page) return null
  if (previewAnchor) {
    const origin = locate(xray, previewAnchor, mode)
    if (!origin) return null
    page.boundary = Math.min(page.boundary, origin.boundary)
  }
  if (selectionBoundary !== undefined) {
    page.boundary = Math.min(page.boundary, selectionBoundary)
  }
  return page
}

/** Standalone audio locators have no aligned text position, even with an ebook. */
export function canUseXray({
  xray,
  format,
  mode,
}: {
  xray: Xray | null | undefined
  format: "readaloud" | "ebook" | "audiobook"
  mode: "text" | "audio"
}) {
  return !!xray?.entities.length && (mode !== "audio" || format === "readaloud")
}
