import {
  type FormatView,
  type RequestView,
} from "@storyteller/web/src/requests/http"
import { describe, expect, test } from "vitest"

import { formatAvailability, getRequestCard } from "./requestCard"

const format = (
  status: FormatView["status"],
  progress = 0,
  error: string | null = null,
): FormatView => ({ status, progress, release: null, error })

function card(
  ebook: FormatView,
  audio: FormatView,
  {
    status = "none",
    progress = 0,
    stage = null,
    overall = 0,
    stageLabel = null,
    etaSeconds = null,
    complete = false,
    closedAt = null,
    kind = "title",
  }: Partial<RequestView["sync"]> &
    Partial<Pick<RequestView, "complete" | "kind" | "closedAt">> = {},
) {
  return getRequestCard({
    kind,
    work: { title: "Book title", authors: [] },
    ebook,
    audio,
    sync: {
      status,
      progress,
      stage,
      overall,
      stageLabel,
      etaSeconds,
    },
    complete,
    closedAt,
  })
}

const ready = format("ready", 1)
const none = format("none")

describe("request card", () => {
  test("history never advertises live progress or a retry for closed unfinished work", () => {
    expect(
      card(format("downloading", 0.42), format("failed"), {
        closedAt: "2026-01-01T00:00:00Z",
      }),
    ).toEqual({
      title: "Book title",
      primary: null,
      problem: null,
      status: "Closed",
      pick: [],
      retrySync: false,
      dismissOnOpen: false,
    })
  })
  test("combines two downloads into one percentage", () => {
    expect(
      card(format("downloading", 0.34), format("downloading", 0.46)),
    ).toEqual({
      title: "Book title",
      primary: null,
      problem: null,
      status: "Downloading 40%",
      percent: 40,
      pick: [],
      retrySync: false,
      dismissOnOpen: false,
    })
  })

  test("opens the ebook while narration downloads", () => {
    expect(card(ready, format("downloading", 0.74))).toMatchObject({
      primary: "Read ebook now",
      status: "Downloading audiobook 74%",
      percent: 74,
      dismissOnOpen: false,
    })
  })

  test("opens the audiobook while the ebook downloads", () => {
    expect(card(format("downloading", 0.3), ready)).toMatchObject({
      primary: "Listen now",
      status: "Downloading ebook 30%",
      percent: 30,
      dismissOnOpen: false,
    })
  })

  test("keeps the ebook usable while waiting to sync narration", () => {
    const waiting = card(ready, ready, { status: "queued" })
    expect(waiting).toMatchObject({
      primary: "Read ebook now",
      status: "Waiting to sync narration",
      dismissOnOpen: false,
    })
    expect(waiting.percent).toBeUndefined()
  })

  test("shows overall sync progress, stage and ETA instead of the stage percentage", () => {
    expect(
      card(ready, format("importing"), {
        status: "syncing",
        progress: 0.32,
        stage: "align",
        overall: 0.85,
        stageLabel: "Aligning narration",
        etaSeconds: 65,
      }),
    ).toMatchObject({
      primary: "Read ebook now",
      status: "Syncing narration 85% · Aligning narration · about 2 min left",
      percent: 85,
      dismissOnOpen: false,
    })
  })

  test("opens the finished read-along and dismisses the Home card on open", () => {
    expect(
      card(ready, ready, { status: "done", complete: true }),
    ).toMatchObject({
      primary: "Open read-along",
      status: "Read-along ready",
      dismissOnOpen: true,
    })
  })

  test("keeps the ebook usable and allows replacing a stalled audiobook", () => {
    expect(card(ready, format("stalled"))).toMatchObject({
      primary: "Read ebook now",
      status: "Audiobook download stalled",
      pick: ["audio"],
    })
  })

  test("keeps the ebook usable and allows retrying a failed sync", () => {
    expect(card(ready, ready, { status: "failed" })).toMatchObject({
      primary: "Read ebook now",
      status: "Narration sync failed",
      retrySync: true,
      dismissOnOpen: false,
    })
  })

  test("offers the picker for only the formats needing attention", () => {
    expect(card(format("choosing"), format("failed"))).toMatchObject({
      primary: null,
      status: "Ebook needs your pick · Couldn't get the audiobook",
      pick: ["ebook", "audio"],
    })
    expect(card(ready, format("failed")).primary).toBe("Read ebook now")
  })

  test("reports imports and ignores the unrequested format", () => {
    expect(card(format("importing"), none)).toMatchObject({
      primary: null,
      status: "Adding ebook to your library",
      pick: [],
    })
    expect(card(none, format("downloading", 0.5)).status).toBe(
      "Downloading audiobook 50%",
    )
    expect(card(ready, none, { complete: true })).toMatchObject({
      primary: "Read ebook now",
      status: "Ready to read",
      dismissOnOpen: true,
    })
    expect(card(none, ready, { complete: true })).toMatchObject({
      primary: "Listen now",
      status: "Ready to listen",
      dismissOnOpen: true,
    })
  })

  test("does not dismiss an add-format request that is waiting for sync", () => {
    expect(
      card(none, ready, { status: "queued", kind: "add_format" }),
    ).toMatchObject({
      primary: "Read ebook now",
      status: "Waiting to sync narration",
      dismissOnOpen: false,
    })
  })

  test("keeps the book's own format usable while adding the other", () => {
    expect(
      card(none, format("downloading", 0.4), { kind: "add_format" }),
    ).toMatchObject({
      primary: "Read ebook now",
      status: "Downloading audiobook 40%",
      pick: [],
    })
    expect(
      card(format("downloading", 0.4), none, { kind: "add_format" }),
    ).toMatchObject({ primary: "Listen now", status: "Downloading ebook 40%" })
  })

  test("reports paused narration without offering failed-sync retry", () => {
    expect(card(ready, ready, { status: "paused" })).toMatchObject({
      primary: "Read ebook now",
      status: "Narration sync paused",
      retrySync: false,
    })
  })

  test("keeps download progress when the other format needs attention", () => {
    expect(card(format("choosing"), format("downloading", 0.74))).toMatchObject(
      {
        status: "Ebook needs your pick · Downloading audiobook 74%",
        percent: 74,
        pick: ["ebook"],
      },
    )
  })

  test("says why each format is held up, naming it once", () => {
    expect(
      card(
        format("failed", 0, "Ebook: the download stopped with an error"),
        format("choosing", 0, "No one is sharing this version right now"),
      ).problem,
    ).toBe(
      "Ebook: the download stopped with an error\nAudiobook: No one is sharing this version right now",
    )
  })

  test("shows a retried import as stuck, without the server's own details", () => {
    const { problem, pick } = card(
      format("importing", 1, "ENOSPC: no space left, open '/data/assets/x'"),
      ready,
    )
    expect(problem).toBe(
      "Ebook: couldn’t be added to your library yet. The server keeps trying.",
    )
    expect(pick).toEqual([])
  })

  test("drops an old reason once the format is in or the request is closed", () => {
    expect(card(format("ready", 1, "old"), none).problem).toBeNull()
    expect(
      card(format("failed", 0, "old"), none, {
        closedAt: "2026-01-01T00:00:00Z",
      }).problem,
    ).toBeNull()
  })

  test("reports a request with no work underway as pending", () => {
    expect(card(none, none)).toMatchObject({
      status: "Request pending",
      primary: null,
    })
  })
})

describe("format availability", () => {
  const both = ["ebook", "audio"] as const
  const no = () => false
  test("is not found only when no format in scope has a usable release", () => {
    expect(formatAvailability(both, no, no)).toEqual({
      missing: ["ebook", "audio"],
      unsure: [],
      notFound: true,
      available: null,
      line: null,
    })
    expect(
      formatAvailability(both, (format) => format === "audio", no),
    ).toEqual({
      missing: ["ebook"],
      unsure: [],
      notFound: false,
      available: "audio",
      line: "Audiobook available · no EPUB yet",
    })
    expect(
      formatAvailability(both, (format) => format === "ebook", no),
    ).toEqual({
      missing: ["audio"],
      unsure: [],
      notFound: false,
      available: "ebook",
      line: "Ebook available · no audiobook yet",
    })
    expect(formatAvailability(["ebook"], no, no).notFound).toBe(true)
    expect(formatAvailability(both, () => true, no).line).toBeNull()
  })

  test("is unsure of a missing format while a collection could not be opened", () => {
    const audioOnly = (format: string) => format === "audio"
    expect(formatAvailability(both, audioOnly, () => true)).toEqual({
      missing: ["ebook"],
      unsure: ["ebook"],
      notFound: false,
      available: "audio",
      line: null,
    })
    expect(formatAvailability(both, no, audioOnly).unsure).toEqual(["audio"])
  })
})
