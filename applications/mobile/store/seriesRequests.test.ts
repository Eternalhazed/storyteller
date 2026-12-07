import { type SeriesSummaryBook } from "@storyteller/web/src/catalog/seriesSummaryTypes"
import {
  type FormatView,
  type RequestView,
} from "@storyteller/web/src/requests/http"
import { expect, test } from "vitest"

import { parsePickerTarget } from "./requestNavigation"
import { catalogBookPickerHref, describeSeriesBatch } from "./seriesRequests"

const SERIES = "00000000-0000-4000-8000-000000000001"
const SERVER = "00000000-0000-4000-8000-000000000002"

const entry: SeriesSummaryBook = {
  position: 4,
  coverUrl: null,
  releaseDate: null,
  released: true,
  work: {
    title: "Fourth volume",
    authors: ["A. Writer"],
    series: { name: "Main sequence", position: 4 },
    language: "en",
    ids: { catalog: "fixture-4" },
  },
}

const format = (status: FormatView["status"]): FormatView => ({
  status,
  progress: 0,
  release: null,
  error: null,
})

function request(
  title: string,
  ebook: FormatView["status"],
  audio: FormatView["status"],
): RequestView {
  return {
    uuid: "00000000-0000-4000-8000-000000000003",
    bookUuid: "00000000-0000-4000-8000-000000000004",
    kind: "gap",
    work: { title, authors: [] },
    ebook: format(ebook),
    audio: format(audio),
    sync: {
      status: "none",
      progress: 0,
      stage: null,
      overall: 0,
      stageLabel: null,
      etaSeconds: null,
    },
    complete: false,
    createdAt: "2027-10-12T00:00:00.000Z",
    closedAt: null,
    hiddenFromHome: false,
  }
}

test("the next-book action targets the resolved catalog work and position, not title entry", () => {
  const destination = catalogBookPickerHref(SERVER, SERIES, entry)
  expect(destination.pathname).toBe("/request/new")
  expect(destination.params.serverUuid).toBe(SERVER)
  expect(parsePickerTarget(destination.params)).toMatchObject({
    kind: "gap",
    resolved: true,
    input: { seriesUuid: SERIES, position: 4 },
    work: entry.work,
  })
})

test("batch results show both outcomes of a pair and do not count a format that was not requested", () => {
  const result = describeSeriesBatch({
    requests: [
      request("Fourth volume", "downloading", "choosing"),
      request("Fifth volume", "ready", "none"),
    ],
    skipped: [{ position: 6, title: "Sixth volume", reason: "requested" }],
  })
  expect(result).toEqual({
    started: ["Fourth volume (Ebook)", "Fifth volume (Ebook)"],
    pick: ["Fourth volume (Audiobook)"],
  })
})
