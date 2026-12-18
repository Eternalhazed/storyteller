import type {
  AntiqueEdition,
  MapPreference,
} from "@/store/persistence/antiqueMap"

type Size = { width: number; height: number }
type Frame = Size & { imageWidth: number; imageHeight: number }
type Pose = { x: number; y: number; scale: number }

// Before source tracking, preferences stored just the selected file.
export function savedAntiques(saved: MapPreference): AntiqueEdition[] {
  return saved.antiques ?? (saved.file ? [{ file: saved.file }] : [])
}

export function addAntique(
  current: MapPreference,
  requested: MapPreference,
  antique: AntiqueEdition,
  available: (entry: AntiqueEdition) => boolean = () => true,
): MapPreference {
  const history = savedAntiques(current)
  if (
    antique.source &&
    history.some((entry) => entry.source === antique.source && available(entry))
  )
    return current
  // A paid request may finish after the reader switched editions.
  return {
    edition: current === requested ? "Antique" : current.edition,
    file: current === requested ? antique.file : (current.file ?? antique.file),
    antiques: [...history, antique],
  }
}

export function canRegenerate(available: AntiqueEdition[], enhanced?: string) {
  return (
    !!enhanced &&
    available.length > 0 &&
    !available.some((antique) => antique.source === enhanced)
  )
}

export function fitMap({ width, height }: Size, image: Size): Frame {
  const ratio = Math.min(width / image.width, height / image.height)
  return {
    width,
    height,
    imageWidth: image.width * ratio,
    imageHeight: image.height * ratio,
  }
}

export const fitted = { x: 0, y: 0, scale: 1 }
const maxScale = 16

// Offsets are relative to the viewport center. Keep letterboxed axes centered.
function bound(offset: number, extent: number) {
  "worklet"
  if (extent <= 0) return 0
  const limit = extent / 2
  return Math.max(-limit, Math.min(offset, limit))
}

export function positionMap(
  frame: Frame,
  scale: number,
  x: number,
  y: number,
): Pose {
  "worklet"
  return {
    scale,
    x: bound(x, frame.imageWidth * scale - frame.width),
    y: bound(y, frame.imageHeight * scale - frame.height),
  }
}

export function zoomMap(
  frame: Frame,
  pose: Pose,
  factor: number,
  x = 0,
  y = 0,
) {
  "worklet"
  const scale = Math.max(1, Math.min(maxScale, pose.scale * factor))
  const ratio = scale / pose.scale
  return positionMap(
    frame,
    scale,
    x + (pose.x - x) * ratio,
    y + (pose.y - y) * ratio,
  )
}
