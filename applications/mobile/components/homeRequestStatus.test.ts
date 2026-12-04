import { expect, test } from "vitest"

import { homeSyncStatus } from "./homeRequestStatus"

test("omits unavailable sync progress and ETA", () => {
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
