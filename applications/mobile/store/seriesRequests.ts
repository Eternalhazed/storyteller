import {
  type SeriesBatchResponse,
  type SeriesBatchSkip,
  type SeriesSummaryBook,
} from "@storyteller/web/src/catalog/seriesSummaryTypes"
import { type RequestFormat } from "@storyteller/web/src/requests/types"

import { type UUID } from "@/uuid"

import { REQUEST_FORMAT_LABEL, canPickRequestRelease } from "./requestCard"
import { requestPickerHref } from "./requestNavigation"

export function catalogBookPickerHref(
  serverUuid: UUID,
  seriesUuid: UUID,
  entry: SeriesSummaryBook,
) {
  return requestPickerHref(serverUuid, {
    kind: "gap",
    input: {
      seriesUuid,
      seriesName: entry.work.series.name,
      position: entry.position,
    },
    work: entry.work,
    resolved: true,
  })
}

export const SERIES_SKIP_LABEL: Record<SeriesBatchSkip["reason"], string> = {
  owned: "Already on your shelf",
  requested: "Already requested",
  unreleased: "Not out yet",
  "not-found": "Not found in the catalog",
}

const FORMATS: readonly RequestFormat[] = ["ebook", "audio"]

export function describeSeriesBatch({ requests }: SeriesBatchResponse) {
  const started: string[] = []
  const waiting: string[] = []
  const pick: string[] = []
  for (const request of requests) {
    for (const format of FORMATS) {
      const { status } = request[format]
      const result =
        status === "waiting"
          ? waiting
          : canPickRequestRelease(status)
            ? pick
            : status === "downloading" ||
                status === "importing" ||
                status === "ready"
              ? started
              : null
      if (result)
        result.push(`${request.work.title} (${REQUEST_FORMAT_LABEL[format]})`)
    }
  }
  return { started, waiting, pick }
}
