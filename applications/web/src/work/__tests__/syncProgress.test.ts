import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

import { setupTestDb, type TestDbContext } from "@/__tests__/harness/testDb"
import {
  type ProgressEstimate,
  getSyncStageWeights,
  syncProgress,
} from "@/work/syncProgress"

const NOW = Date.parse("2026-04-16T00:03:00Z")
const weights = {
  SPLIT_TRACKS: 0.1,
  TRANSCRIBE_CHAPTERS: 0.75,
  SYNC_CHAPTERS: 0.15,
}
const firstRun: ProgressEstimate = { weights, startStage: "SPLIT_TRACKS" }

beforeEach(() => {
  globalThis.syncStageWeightCache = undefined
  vi.spyOn(Date, "now").mockReturnValue(NOW)
})

afterEach(() => {
  globalThis.syncStageWeightCache = undefined
  vi.restoreAllMocks()
})

function recordHistory(ctx: TestDbContext, samples: number[][]) {
  const insert = ctx.sqlite.prepare(
    "INSERT INTO job (type, status, stats, finished_at) VALUES ('book_align', 'DONE', ?, '2026-04-15 00:00:00')",
  )
  for (const [split, transcribe, sync] of samples) {
    insert.run(
      JSON.stringify({
        stages: {
          SPLIT_TRACKS: split,
          TRANSCRIBE_CHAPTERS: transcribe,
          SYNC_CHAPTERS: sync,
        },
      }),
    )
  }
}

describe("alignment history weights", () => {
  test("defaults until three complete jobs, with one refresh per five minutes", async () => {
    using ctx = setupTestDb()
    recordHistory(ctx, [
      [20, 60, 20],
      [20, 60, 20],
      [20, 60],
    ])
    const first = getSyncStageWeights()
    expect(getSyncStageWeights()).toBe(first)
    expect(await first).toEqual(weights)

    recordHistory(ctx, [[20, 60, 20]])
    expect(await getSyncStageWeights()).toEqual(weights)
    vi.mocked(Date.now).mockReturnValue(NOW + 5 * 60_000)
    expect(await getSyncStageWeights()).toEqual({
      SPLIT_TRACKS: 0.2,
      TRANSCRIBE_CHAPTERS: 0.6,
      SYNC_CHAPTERS: 0.2,
    })
  })

  test("normalizes the stage medians of the newest 20 usable DONE alignments", async () => {
    using ctx = setupTestDb()
    recordHistory(ctx, [
      [100, 10, 20],
      ...Array.from({ length: 10 }, () => [10, 70, 20]),
      ...Array.from({ length: 10 }, () => [20, 60, 20]),
      [100, 10],
      [100, 10, 0],
    ])
    ctx.sqlite.exec(`
      INSERT INTO job (type, status, stats, finished_at) VALUES
        ('book_xray','DONE','{"stages":{"SPLIT_TRACKS":100,"TRANSCRIBE_CHAPTERS":10,"SYNC_CHAPTERS":20}}','2026-04-16 00:00:00'),
        ('book_align','ERROR','{"stages":{"SPLIT_TRACKS":100,"TRANSCRIBE_CHAPTERS":10,"SYNC_CHAPTERS":20}}','2026-04-16 00:00:00'),
        ('book_align','DONE','not-json','2026-04-16 00:00:00');
    `)
    expect(await getSyncStageWeights()).toEqual({
      SPLIT_TRACKS: 0.15,
      TRANSCRIBE_CHAPTERS: 0.65,
      SYNC_CHAPTERS: 0.2,
    })
    const legacy = await syncProgress({
      status: "PROCESSING",
      currentStage: "TRANSCRIBE_CHAPTERS",
      stageProgress: 0.25,
    })
    expect(legacy.overall).toBeCloseTo(0.3125)
    const running = await syncProgress({
      status: "RUNNING",
      stage: "TRANSCRIBE_CHAPTERS",
      progress: 0.25,
      progressEstimate: firstRun,
    })
    expect(running.overall).toBeCloseTo(0.2875)
    expect(
      (
        await syncProgress({
          status: "RUNNING",
          stage: "SPLIT_TRACKS",
          progress: 1,
          progressEstimate: firstRun,
        })
      ).overall,
    ).toBe(0.1)
  })
})

describe("whole-sync progress", () => {
  test("clamps within stages and stays monotonic at stage changes", async () => {
    const result = await Promise.all(
      (
        [
          { stage: "SPLIT_TRACKS", progress: -0.1 },
          { stage: "SPLIT_TRACKS", progress: 1.1 },
          { stage: "TRANSCRIBE_CHAPTERS", progress: 0 },
          { stage: "TRANSCRIBE_CHAPTERS", progress: 1 },
          { stage: "SYNC_CHAPTERS", progress: 0 },
          { stage: "SYNC_CHAPTERS", progress: 1.1 },
        ] as const
      ).map(({ stage, progress }) =>
        syncProgress({
          status: "RUNNING",
          stage,
          progress,
          progressEstimate: firstRun,
        }),
      ),
    )
    expect(result.map(({ overall }) => overall)).toEqual([
      0, 0.1, 0.1, 0.85, 0.85, 1,
    ])
    expect(result.map(({ stageLabel }) => stageLabel)).toEqual([
      "Preparing audio",
      "Preparing audio",
      "Transcribing",
      "Transcribing",
      "Matching text to narration",
      "Matching text to narration",
    ])
  })

  test("queued is zero, done is complete, and unstarted runs have no stage", async () => {
    const sync = { stage: "SYNC_CHAPTERS", progress: 0.9 } as const
    expect(await syncProgress({ ...sync, status: "QUEUED" })).toMatchObject({
      overall: 0,
      etaSeconds: null,
    })
    expect(await syncProgress({ ...sync, status: "DONE" })).toMatchObject({
      overall: 1,
      etaSeconds: null,
    })
    expect(
      await syncProgress({ status: "RUNNING", stage: null, progress: 0 }),
    ).toEqual({
      overall: 0,
      stage: null,
      stageLabel: null,
      etaSeconds: null,
    })
  })

  test("extrapolates only after two minutes and five percent on a running job", async () => {
    const job = {
      status: "RUNNING",
      stage: "SPLIT_TRACKS",
      progress: 0.5,
      startedAt: "2026-04-16 00:01:00",
      progressEstimate: firstRun,
    } as const
    expect((await syncProgress(job)).etaSeconds).toBe(2280)
    expect(
      (await syncProgress({ ...job, progress: 0.49 })).etaSeconds,
    ).toBeNull()
    expect(
      (await syncProgress({ ...job, startedAt: "2026-04-16 00:01:01" }))
        .etaSeconds,
    ).toBeNull()
    expect(
      (await syncProgress({ ...job, startedAt: "unknown" })).etaSeconds,
    ).toBeNull()
    expect(
      (await syncProgress({ ...job, status: "PAUSED" })).etaSeconds,
    ).toBeNull()
    expect(
      (
        await syncProgress({
          ...job,
          progressEstimate: { weights, startStage: null },
        })
      ).etaSeconds,
    ).toBeNull()
  })

  test("uses only work in this run for ETA when starting at a later stage", async () => {
    const job = {
      status: "RUNNING",
      stage: "SYNC_CHAPTERS",
      progress: 0,
      startedAt: "2026-04-16T00:00:00Z",
      progressEstimate: { weights, startStage: "SYNC_CHAPTERS" },
    } as const
    expect(await syncProgress(job)).toMatchObject({
      overall: 0.85,
      etaSeconds: null,
    })
    const halfway = await syncProgress({ ...job, progress: 0.5 })
    expect(halfway.overall).toBeCloseTo(0.925)
    expect(halfway.etaSeconds).toBe(180)
  })
})
