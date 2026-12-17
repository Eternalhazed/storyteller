import type { ScannedMap } from "@/modules/readium/src/ReadiumModule"
import { searchKey } from "@/store/library"

type Size = { width: number; height: number }
type Frame = Size & { imageWidth: number; imageHeight: number }
type Pose = { x: number; y: number; scale: number }
type Label = ScannedMap["labels"][number]
type IndexedLabel = { label: Label; key: string }

export function indexMapLabels(labels: Label[]) {
  return labels
    .map((label) => ({ label, key: searchKey(label.text) }))
    .filter(({ key }) => key !== "")
}

export function findMapLabels(index: IndexedLabel[], query: string) {
  const term = searchKey(query)
  return term ? index.filter(({ key }) => key.includes(term)) : []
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

export function focusMapLabel(frame: Frame, label: Label) {
  const { imageWidth, imageHeight, width, height } = frame
  if (!width || !height) return fitted
  // Aim for a readable label without cropping a long name on a narrow phone.
  const scale = Math.max(
    1,
    Math.min(
      maxScale,
      (width * 0.8) / (label.width * imageWidth),
      Math.min(36, height * 0.6) / (label.height * imageHeight),
    ),
  )
  return positionMap(
    frame,
    scale,
    (0.5 - label.x - label.width / 2) * imageWidth * scale,
    (0.5 - label.y - label.height / 2) * imageHeight * scale,
  )
}
