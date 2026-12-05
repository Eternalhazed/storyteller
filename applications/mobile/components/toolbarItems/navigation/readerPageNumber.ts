import { positionToPageCount } from "@/links"
import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"

function positionFromTotalProgression(
  totalProgression: number | undefined,
  positionCount: number,
) {
  if (totalProgression === undefined || positionCount === 0) return undefined
  return 1 + Math.floor(totalProgression * (positionCount - 1))
}

export function getReaderBookPage(
  locator: ReadiumLocator | undefined,
  positionCount: number,
) {
  const position =
    locator?.locations?.position ??
    positionFromTotalProgression(
      locator?.locations?.totalProgression,
      positionCount,
    )
  return position === undefined ? undefined : positionToPageCount(position)
}

export function withNarrationPagePosition(
  viewport: ReadiumLocator,
  narrationTotalProgression: number,
  positionCount: number,
): ReadiumLocator {
  const position = positionFromTotalProgression(
    narrationTotalProgression,
    positionCount,
  )
  if (position === undefined) return viewport
  // Only replace the page label coordinate. The rendered progression and
  // measured fragment/text bounds still drive jumps and visible matching.
  return { ...viewport, locations: { ...viewport.locations, position } }
}
