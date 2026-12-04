import { skipToken } from "@reduxjs/toolkit/query"

import { type SeriesSummaryBook } from "@storyteller/web/src/catalog/seriesSummaryTypes"

import { serverApi } from "@/store/serverApi"
import { type UUID } from "@/uuid"

/** Use the same account-scoped request list as the Home activity strip. */
export function useCatalogBookRequest(
  serverUuid: UUID | null | undefined,
  entry: SeriesSummaryBook | undefined,
  subscribe = false,
) {
  const key = entry?.work.ids?.["catalog"]
  const args =
    serverUuid && key ? { serverUuid, open: true as const } : skipToken
  serverApi.endpoints.listRequests.useQuerySubscription(
    subscribe ? args : skipToken,
  )
  const { request } = serverApi.endpoints.listRequests.useQueryState(args, {
    selectFromResult: ({ currentData }) => ({
      request: key
        ? currentData?.find(
            (request) =>
              request.kind !== "add_format" &&
              request.work.ids?.["catalog"] === key,
          )
        : undefined,
    }),
  })
  return request
}
