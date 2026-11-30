import { type RequestView } from "@storyteller/web/src/requests/http"
import { expect, test } from "vitest"

import { homeRequestStatus, homeSyncStatus } from "./homeRequestStatus"

function format(status: RequestView["ebook"]["status"], progress = 0) {
  return { status, progress, release: null, error: null }
}

const noSync = { status: "none", progress: 0, stage: null } as const

test("shows only the active downloads in the combined progress", () => {
  const ebook = format("downloading", 0.24)
  const audio = format("downloading", 0.6)
  expect(homeRequestStatus({ ebook, audio, sync: noSync })).toEqual({
    label: "Downloading 42%",
    percent: 42,
  })
  expect(
    homeRequestStatus({ ebook: format("ready", 1), audio, sync: noSync }),
  ).toEqual({ label: "Downloading 60%", percent: 60 })
})

test("distinguishes importing from a queued or active narration sync", () => {
  const ebook = format("ready", 1)
  const audio = format("ready", 1)
  expect(
    homeRequestStatus({ ebook, audio: format("importing", 1), sync: noSync }),
  ).toEqual({ label: "Adding to your library" })
  expect(
    homeRequestStatus({ ebook, audio, sync: { ...noSync, status: "queued" } }),
  ).toEqual({ label: "Waiting to sync narration" })
  expect(
    homeRequestStatus({
      ebook,
      audio,
      sync: {
        status: "syncing",
        overall: 0.62,
        stageLabel: "Transcribing",
        etaSeconds: 2_400,
      },
    }),
  ).toEqual({
    label: "Syncing narration 62% · Transcribing · about 40 min left",
    percent: 62,
  })
})

test("omits unavailable sync components without substituting the per-stage percent", () => {
  const ebook = format("ready", 1)
  const audio = format("ready", 1)
  const legacy = {
    status: "syncing",
    progress: 0.4,
    stage: "TRANSCRIBE",
  } as const
  expect(homeRequestStatus({ ebook, audio, sync: legacy })).toEqual({
    label: "Syncing narration",
  })
  expect(
    homeSyncStatus("syncing", { overall: 0.62, stageLabel: null }),
  ).toEqual({
    label: "Syncing narration 62%",
    percent: 62,
  })
  expect(homeSyncStatus("syncing", { stageLabel: "Transcribing" })).toEqual({
    label: "Syncing narration · Transcribing",
  })
})

test("paused and failed jobs do not display progress or ETA", () => {
  const progress = {
    overall: 0.62,
    stageLabel: "Transcribing",
    etaSeconds: 2_400,
  }
  expect(homeSyncStatus("paused", progress)).toEqual({
    label: "Narration sync paused",
  })
  expect(homeSyncStatus("failed", progress)).toEqual({
    label: "Narration sync failed",
  })
})

test("distinguishes which requested format is ready", () => {
  const ebook = format("ready", 1)
  const audio = format("ready", 1)
  expect(
    homeRequestStatus({ ebook, audio: format("none"), sync: noSync }),
  ).toEqual({
    label: "Ready to read",
  })
  expect(
    homeRequestStatus({ ebook: format("none"), audio, sync: noSync }),
  ).toEqual({
    label: "Ready to listen",
  })
  expect(
    homeRequestStatus({ ebook, audio, sync: { ...noSync, status: "done" } }),
  ).toEqual({ label: "Read-along ready" })
})
