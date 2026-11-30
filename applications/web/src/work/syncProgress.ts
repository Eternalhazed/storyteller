import { sql } from "kysely"

import { db } from "@/database/connection"
import { toIsoDateTimeString } from "@/dates"
import type { JobStatus } from "@/jobStatuses"

import type { StageName } from "./jobStats"

const STAGE_LABELS = {
  SPLIT_TRACKS: "Preparing audio",
  TRANSCRIBE_CHAPTERS: "Transcribing",
  SYNC_CHAPTERS: "Matching text to narration",
} as const satisfies Record<StageName, string>

type StageWeights = Readonly<Record<StageName, number>>

const DEFAULT_WEIGHTS: StageWeights = {
  SPLIT_TRACKS: 0.1,
  TRANSCRIBE_CHAPTERS: 0.75,
  SYNC_CHAPTERS: 0.15,
}

/** Pinned when the job first runs; only the baseline resets on another run. */
export type ProgressEstimate = {
  weights: StageWeights
  startStage: StageName | null
}

export type SyncProgress = {
  overall: number
  stage: StageName | null
  stageLabel: (typeof STAGE_LABELS)[StageName] | null
  etaSeconds: number | null
}

type JobProgress = {
  status: JobStatus
  stage: StageName | null
  progress: number
  startedAt?: string | null
  progressEstimate?: ProgressEstimate | null
}

type LegacyProgress = {
  status: "CREATED" | "QUEUED" | "PROCESSING" | "STOPPED" | "ERROR" | "ALIGNED"
  currentStage: StageName
  stageProgress: number
}

const HISTORY_LIMIT = 20
const CACHE_MS = 5 * 60_000

// Share the cache across Next's separate route bundles in this process.
declare global {
  // eslint-disable-next-line no-var
  var syncStageWeightCache:
    | { expiresAt: number; weights: Promise<StageWeights> }
    | undefined
}

function median(values: number[]): number {
  values.sort((a, b) => a - b)
  const mid = Math.floor(values.length / 2)
  if (values.length % 2) return values[mid] ?? 0
  return ((values[mid - 1] ?? 0) + (values[mid] ?? 0)) / 2
}

function stageDuration(stage: StageName) {
  return sql<number>`json_extract(case when json_valid(stats) then stats end, ${`$.stages.${stage}`})`
}

async function loadStageWeights(): Promise<StageWeights> {
  const splitMs = stageDuration("SPLIT_TRACKS")
  const transcribeMs = stageDuration("TRANSCRIBE_CHAPTERS")
  const syncMs = stageDuration("SYNC_CHAPTERS")
  let query = db
    .selectFrom("job")
    .select([
      splitMs.as("split"),
      transcribeMs.as("transcribe"),
      syncMs.as("sync"),
    ])
    .where("status", "=", "DONE")
    .where("type", "=", "book_align")
    .where("stats", "is not", null)
    .orderBy("finishedAt", "desc")
    .orderBy(sql`rowid`, "desc")
    .limit(HISTORY_LIMIT)

  for (const duration of [splitMs, transcribeMs, syncMs]) {
    query = query
      .where(sql<string>`typeof(${duration})`, "in", ["integer", "real"])
      .where(duration, ">", 0)
      .where(duration, "<", Number.MAX_VALUE)
  }

  const rows = await query.execute()
  if (rows.length < 3) return DEFAULT_WEIGHTS

  const split = median(rows.map((row) => row.split))
  const transcribe = median(rows.map((row) => row.transcribe))
  const sync = median(rows.map((row) => row.sync))
  const total = split + transcribe + sync
  return {
    SPLIT_TRACKS: split / total,
    TRANSCRIBE_CHAPTERS: transcribe / total,
    SYNC_CHAPTERS: sync / total,
  }
}

export function getSyncStageWeights(): Promise<StageWeights> {
  const now = Date.now()
  const current = globalThis.syncStageWeightCache
  if (current && current.expiresAt > now) return current.weights

  const weights = loadStageWeights().catch((err: unknown) => {
    if (globalThis.syncStageWeightCache?.weights === weights) {
      globalThis.syncStageWeightCache = undefined
    }
    throw err
  })
  globalThis.syncStageWeightCache = { expiresAt: now + CACHE_MS, weights }
  return weights
}

function clamp(progress: number): number {
  return Number.isNaN(progress) ? 0 : Math.min(Math.max(progress, 0), 1)
}

function stageOffset(weights: StageWeights, stage: StageName): number {
  if (stage === "SPLIT_TRACKS") return 0
  if (stage === "TRANSCRIBE_CHAPTERS") return weights.SPLIT_TRACKS
  return weights.SPLIT_TRACKS + weights.TRANSCRIBE_CHAPTERS
}

export async function syncProgress(
  source: JobProgress | LegacyProgress,
): Promise<SyncProgress> {
  const job = "progress" in source ? source : null
  const stage = "stage" in source ? source.stage : source.currentStage
  const stageLabel = stage ? STAGE_LABELS[stage] : null
  const { status } = source
  if (status === "DONE" || status === "ALIGNED") {
    return { overall: 1, stage, stageLabel, etaSeconds: null }
  }
  if (status === "QUEUED" || status === "CREATED" || !stage) {
    return { overall: 0, stage, stageLabel, etaSeconds: null }
  }

  const estimate = job?.progressEstimate
  const weights = estimate?.weights ?? (await getSyncStageWeights())
  const stageProgress =
    "progress" in source ? source.progress : source.stageProgress
  const overall = clamp(
    stageOffset(weights, stage) + weights[stage] * clamp(stageProgress),
  )
  let etaSeconds = null
  if (
    status === "RUNNING" &&
    overall >= 0.05 &&
    estimate?.startStage &&
    job?.startedAt
  ) {
    const startedAt = toIsoDateTimeString(job.startedAt)
    const elapsed = startedAt ? (Date.now() - Date.parse(startedAt)) / 1000 : 0
    const progressMade = overall - stageOffset(weights, estimate.startStage)
    if (elapsed >= 120 && progressMade > 0 && overall < 1) {
      etaSeconds = Math.round((elapsed * (1 - overall)) / progressMade)
    }
  }
  return { overall, stage, stageLabel, etaSeconds }
}
