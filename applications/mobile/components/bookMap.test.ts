import { expect, test } from "vitest"

import {
  addAntique,
  canRegenerate,
  fitMap,
  fitted,
  positionMap,
  savedAntiques,
  zoomMap,
} from "./bookMap"

const phone = fitMap({ width: 320, height: 480 }, { width: 2048, height: 1024 })

const legacy = {
  edition: "Antique",
  file: "00000000-0000-0000-0000-000000000001",
} as const
const updated = {
  file: "00000000-0000-0000-0000-000000000002",
  source: "enhanced-v2",
} as const

test("regeneration keeps a legacy Antique selectable and only offers a new source once", () => {
  const old = savedAntiques(legacy)
  expect(canRegenerate(old)).toBe(false)
  expect(canRegenerate(old, updated.source)).toBe(true)
  const saved = addAntique(legacy, legacy, updated)
  expect(saved.file).toBe(updated.file)
  const editions = savedAntiques({ ...saved, file: legacy.file })
  expect(editions).toEqual([{ file: legacy.file }, updated])
  expect(canRegenerate(editions, updated.source)).toBe(false)
  expect(canRegenerate(editions, "enhanced-v3")).toBe(true)
})

test("a late Antique download doesn't override a newer reader choice", () => {
  const result = addAntique({ ...legacy, edition: "Original" }, legacy, updated)
  expect(result.edition).toBe("Original")
  expect(result.file).toBe(legacy.file)
  expect(savedAntiques(result)).toContainEqual(updated)
})

test("a duplicate completion keeps the newest selection and every prior edition", () => {
  const saved = addAntique(legacy, legacy, updated)
  const current = { ...saved, file: legacy.file }
  const duplicate = {
    ...updated,
    file: "00000000-0000-0000-0000-000000000003",
  } as const
  expect(addAntique(current, legacy, duplicate)).toBe(current)
  const repaired = addAntique(current, current, duplicate, () => false)
  expect(repaired.file).toBe(duplicate.file)
  expect(savedAntiques(repaired)).toContainEqual({ file: legacy.file })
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
