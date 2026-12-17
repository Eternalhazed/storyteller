import { useWindowDimensions } from "react-native"

import { useAccountPreference } from "@/hooks/useAccountPreference"

export function useNavigationPosition() {
  return useAccountPreference<"auto" | "bottom" | "left">(
    "navigation-position",
    "auto",
  )
}

/** Keep the same navigator mounted when the device rotates or enters split view. */
export function useNavigationRailWidth() {
  const { width, height, fontScale } = useWindowDimensions()
  const { value } = useNavigationPosition()
  if (value === "bottom" || height < 420) return 0
  const rail = Math.ceil(112 * Math.min(1.45, Math.max(fontScale, 1)))
  // Even a pinned rail must leave room for a usable library in split view.
  return width >= (value === "left" ? 420 + rail : 700) ? rail : 0
}
