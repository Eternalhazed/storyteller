import { useWindowDimensions } from "react-native"

/** Keep the same navigator mounted when the device rotates or enters split view. */
export function useNavigationRailWidth() {
  const { width, height, fontScale } = useWindowDimensions()
  return width >= 700 && height >= 420
    ? Math.ceil(112 * Math.min(1.45, Math.max(fontScale, 1)))
    : 0
}
