import { parseRequestUuid } from "./requestNavigation"

/**
 * Where a tapped notification opens. A notification that names the app's
 * server opens there; older ones open on the first signed-in server.
 */
export function pushDestination(
  data: Record<string, unknown> | null | undefined,
) {
  const serverUuid = parseRequestUuid(data?.["serverUuid"])
  const server = serverUuid ? { serverUuid } : {}
  const requestUuid = parseRequestUuid(data?.["requestUuid"])
  const milestone = data?.["milestone"]
  if (requestUuid)
    return {
      pathname: "/request/[uuid]" as const,
      params: {
        uuid: requestUuid,
        ...server,
        ...(milestone === "readable" || milestone === "synced"
          ? { open: "true" }
          : {}),
      },
    }
  const recommendationUuid = parseRequestUuid(data?.["recommendationUuid"])
  if (recommendationUuid)
    return {
      pathname: "/recommendations/pick/[uuid]" as const,
      params: { uuid: recommendationUuid, notification: "true", ...server },
    }
  return null
}
