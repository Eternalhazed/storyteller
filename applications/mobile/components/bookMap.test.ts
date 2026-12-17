import { expect, test } from "vitest"

import {
  findMapLabels,
  fitMap,
  fitted,
  focusMapLabel,
  indexMapLabels,
  positionMap,
  zoomMap,
} from "./bookMap"

const box = { x: 0.5, y: 0.5, width: 0.125, height: 0.025 }
const phone = fitMap({ width: 320, height: 480 }, { width: 2048, height: 1024 })

test("matches detected substrings, preserving accents, duplicates and original boxes", () => {
  const first = { ...box, text: "La Rivière" }
  const second = { ...box, x: 0.25, text: "RIVIERE" }
  const labels = indexMapLabels([first, { ...box, text: "  … " }, second])
  expect(labels).toHaveLength(2)
  expect(findMapLabels(labels, " VIÉr ").map(({ label }) => label)).toEqual([
    first,
    second,
  ])
  expect(findMapLabels(labels, "--")).toEqual([])
  expect(findMapLabels(labels, "ocean")).toEqual([])
})

test("zoom keeps the touched point fixed and centers letterboxed axes", () => {
  const zoom = zoomMap(phone, fitted, 2, 64, -20)
  expect(zoom.x + 64 * zoom.scale).toBe(64)
  expect(zoom.y).toBe(0)
  expect(positionMap(phone, zoom.scale, -800, 800)).toEqual({
    scale: 2,
    x: -160,
    y: 0,
  })
  expect(zoomMap(phone, zoom, 0.25, -55, 80)).toEqual(fitted)
})

test("label focus uses the fitted bitmap, not the full height of a portrait viewport", () => {
  const label = { ...box, text: "Port", x: 0.65, y: 0.6 }
  const { x, y, scale } = focusMapLabel(phone, label)
  expect(scale).toBeGreaterThan(3)
  expect(x + (label.x + label.width / 2 - 0.5) * 320 * scale).toBeCloseTo(0)
  expect(y + (label.y + label.height / 2 - 0.5) * 160 * scale).toBeCloseTo(0)
})

test("a wide label at the bottom right stays visible without panning beyond the edge", () => {
  const landscape = fitMap(
    { width: 540, height: 140 },
    { width: 1600, height: 2000 },
  )
  const label = { ...box, text: "South Coast", x: 0.25, width: 0.75, y: 0.975 }
  const { x, y, scale } = focusMapLabel(landscape, label)
  const w = landscape.imageWidth * scale
  const h = landscape.imageHeight * scale
  expect(270 + x + (label.x - 0.5) * w).toBeGreaterThanOrEqual(0)
  expect(270 + x + w / 2).toBeCloseTo(540)
  expect(70 + y + h / 2).toBeCloseTo(140)
})
