import { expect, it, vi } from "vitest"

import { useNavigationRailWidth } from "./LibraryNavigation"

const device = vi.hoisted(() => ({
  width: 850,
  height: 1200,
  fontScale: 1,
  position: "auto",
}))
vi.mock("react-native", () => ({ useWindowDimensions: () => device }))
vi.mock("@/hooks/useAccountPreference", () => ({
  useAccountPreference: () => ({ value: device.position }),
}))

it("honors pinned tabs without squeezing the library in split view", () => {
  expect(useNavigationRailWidth()).toBeGreaterThan(0)
  device.position = "bottom"
  expect(useNavigationRailWidth()).toBe(0)
  device.width = 600
  device.position = "auto"
  expect(useNavigationRailWidth()).toBe(0)
  device.position = "left"
  const rail = useNavigationRailWidth()
  expect(rail).toBeGreaterThan(0)
  device.fontScale = 1.5
  expect(useNavigationRailWidth()).toBeGreaterThan(rail)
  device.width = 550
  expect(useNavigationRailWidth()).toBe(0)
  device.width = 850
  device.height = 380
  expect(useNavigationRailWidth()).toBe(0)
  device.height = 1200
  expect(useNavigationRailWidth()).toBeGreaterThan(0)
})
