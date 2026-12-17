import {
  type Xray,
  type XrayEntityView,
  chapterIndexForHref,
  findEntity,
} from "@storyteller/xray/view"

import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"

import { type XraySnapshot } from "./xrayBoundary"

export type XraySelection = {
  boundary: number
  entity: XrayEntityView
}

/** Selection progression is a layout estimate, not permission to reveal text. */
export function getSelectionXray({
  xray,
  snapshot,
  views,
  selection,
}: {
  xray: Xray | null | undefined
  snapshot: XraySnapshot | null
  views: XrayEntityView[]
  selection: ReadiumLocator | null | undefined
}): XraySelection | null {
  const text = selection?.text?.highlight
  if (
    !xray ||
    !snapshot ||
    !selection ||
    !text?.trim() ||
    !views.length ||
    chapterIndexForHref(xray, selection.href) !== snapshot.chapterIndex
  )
    return null
  const entity = findEntity(views, text)
  return entity ? { boundary: snapshot.boundary, entity } : null
}

export function getXraySelectionFacts(entity: XrayEntityView) {
  return [...entity.facts].sort((a, b) => b.sentence - a.sentence).slice(0, 2)
}
