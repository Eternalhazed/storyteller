import { type Selectable, sql } from "kysely"
import { jsonObjectFrom } from "kysely/helpers/sqlite"

import { type JobEvent, JobEvents } from "@/jobEvents"
import { type JobListFilter, jobListStatuses } from "@/jobList"
import { ACTIVE_JOB_STATUSES, type JobStatus } from "@/jobStatuses"
import { type AlignmentGrade } from "@/shelves"
import type { UUID } from "@/uuid"
import type { RestartMode } from "@/work/distributor"
import type { JobStats } from "@/work/jobStats"
import {
  type RunConfig,
  type RunConfigSummary,
  summarizeRunConfig,
} from "@/work/runConfig"
import type { ProgressEstimate } from "@/work/syncProgress"

import { type Readaloud } from "./books"
import { db } from "./connection"
import { type DB } from "./schema"

export type JobType = "book_align" | "book_xray"

type JobRow = Selectable<DB["job"]>

export type Job = JobRow

export type DisplayJob = Omit<Job, "config" | "progressEstimate"> & {
  config: RunConfigSummary | null
  bookTitle: string | null
  alignmentGrade: AlignmentGrade | null
  // alignmentScore: number | null
  alignmentReportUuid: UUID | null
  alignmentSentenceCoverage: number | null
  alignmentAudioCoverage: number | null
}

export function toDisplayJob(
  job: Job,
  bookTitle: string | null = null,
  alignment?: {
    grade: AlignmentGrade | null
    score: number | null
    sentenceCoverage: number | null
    audioCoverage: number | null
    reportUuid: UUID | null
    hasReport: boolean
  },
): DisplayJob {
  const { progressEstimate: _progressEstimate, ...publicJob } = job
  return {
    ...publicJob,
    config: job.type === "book_align" ? summarizeRunConfig(job.config) : null,
    bookTitle,
    alignmentGrade:
      job.type === "book_align" ? (alignment?.grade ?? null) : null,
    alignmentSentenceCoverage:
      job.type === "book_align" ? (alignment?.sentenceCoverage ?? null) : null,
    alignmentAudioCoverage:
      job.type === "book_align" ? (alignment?.audioCoverage ?? null) : null,
    alignmentReportUuid:
      job.type === "book_align" ? (alignment?.reportUuid ?? null) : null,
  }
}

export type NewJob = {
  type: JobType
  bookUuid: UUID
  restart: RestartMode
  config: RunConfig | null
  position: number
}

export type JobUpdate = Partial<{
  status: JobStatus
  stage: Readaloud["currentStage"] | null
  progress: number
  error: string | null
  startedAt: string | null
  finishedAt: string | null
  position: number
  interruptedCount: number
  stats: JobStats
  progressEstimate: ProgressEstimate
}>

function emit(event: JobEvent) {
  JobEvents.emit("message", event)
}

export async function createJob(job: NewJob): Promise<DisplayJob> {
  const row = await db
    .insertInto("job")
    .values({
      type: job.type,
      bookUuid: job.bookUuid,
      restart: job.restart || null,
      config: job.config ? JSON.stringify(job.config) : null,
      position: job.position,
      status: "QUEUED",
    })
    .returning("uuid")
    .executeTakeFirstOrThrow()

  const createdJob = await getDisplayJob(row.uuid)
  if (!createdJob) {
    throw new Error("Job not found")
  }
  emit({ type: "jobCreated", jobUuid: row.uuid, payload: createdJob })
  return createdJob
}

/**
 * Queue a job for a book unless one of the same type is already active
 * (queued, running or paused), in which case that job is returned. The check
 * and the insert run in one transaction, and a unique index on active jobs
 * backs it up, so two triggers can never queue the same book twice.
 */
export async function queueJobForBook(
  job: Omit<NewJob, "position">,
): Promise<{ job: DisplayJob; created: boolean }> {
  let queued: { uuid: UUID; created: boolean }
  try {
    queued = await db.transaction().execute(async (tr) => {
      const active = await tr
        .selectFrom("job")
        .select("uuid")
        .where("bookUuid", "=", job.bookUuid)
        .where("type", "=", job.type)
        .where("status", "in", ACTIVE_JOB_STATUSES)
        .executeTakeFirst()
      if (active) return { uuid: active.uuid, created: false }

      const last = await tr
        .selectFrom("job")
        .select("position")
        .where("status", "in", ACTIVE_JOB_STATUSES)
        .orderBy("position", "desc")
        .limit(1)
        .executeTakeFirst()

      const row = await tr
        .insertInto("job")
        .values({
          type: job.type,
          bookUuid: job.bookUuid,
          restart: job.restart || null,
          config: job.config ? JSON.stringify(job.config) : null,
          position: (last?.position ?? -1) + 1,
          status: "QUEUED",
        })
        .returning("uuid")
        .executeTakeFirstOrThrow()
      return { uuid: row.uuid, created: true }
    })
  } catch (error) {
    // Another connection queued one between our check and insert.
    if (!isUniqueConstraintError(error)) throw error
    const existing = await getActiveJobForBook(job.bookUuid, job.type)
    if (!existing) throw error
    return { job: existing, created: false }
  }

  const display = await getDisplayJob(queued.uuid)
  if (!display) throw new Error("Job not found")
  if (queued.created) {
    emit({ type: "jobCreated", jobUuid: queued.uuid, payload: display })
  }
  return { job: display, created: queued.created }
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "SQLITE_CONSTRAINT_UNIQUE"
  )
}

export async function getJob(uuid: UUID): Promise<Job | null> {
  const row = await db
    .selectFrom("job")
    .selectAll()
    .where("uuid", "=", uuid)
    .limit(1)
    .executeTakeFirst()

  return row ?? null
}

export async function getJobs(filter?: {
  statuses?: readonly JobStatus[]
  type?: JobType
}): Promise<Job[]> {
  let query = db.selectFrom("job").selectAll()
  if (filter?.statuses?.length) {
    query = query.where("status", "in", filter.statuses)
  }
  if (filter?.type) {
    query = query.where("type", "=", filter.type)
  }
  const rows = await query
    .orderBy("position", "asc")
    .orderBy("createdAt", "asc")
    .execute()

  return rows
}

function getDisplayJobBase() {
  return db
    .selectFrom("job")
    .leftJoin("book", "book.uuid", "job.bookUuid")
    .selectAll("job")
    .select("book.title as bookTitle")
    .select((eb) =>
      jsonObjectFrom(
        eb
          .selectFrom("alignmentReport")
          .select((eb) => [
            "uuid",
            "grade",
            "sentenceCoverage",
            "audioCoverage",
            eb
              .case()
              .when("report", "is not", null)
              .then(true)
              .else(false)
              .end()
              .as("hasReport"),
          ])
          .whereRef("alignmentReport.jobUuid", "=", "job.uuid")
          .orderBy("createdAt", "desc"),
      ).as("alignment"),
    )
}

export async function getDisplayJob(uuid: UUID): Promise<DisplayJob | null> {
  const row = await getDisplayJobBase()
    .where("job.uuid", "=", uuid)
    .executeTakeFirst()
  if (!row) {
    return null
  }
  const { bookTitle, alignment, ...job } = row
  return toDisplayJob(job, bookTitle ?? null, {
    grade: alignment?.grade ?? null,
    sentenceCoverage: alignment?.sentenceCoverage ?? null,
    audioCoverage: alignment?.audioCoverage ?? null,
    reportUuid: alignment?.hasReport ? (alignment.uuid ?? null) : null,
    hasReport: alignment?.hasReport ?? false,
    score: null,
  })
}

export async function getDisplayJobs(
  filter?: JobListFilter,
): Promise<DisplayJob[]> {
  let query = getDisplayJobBase()

  const statuses = jobListStatuses(filter)
  if (statuses) {
    query = query.where("job.status", "in", statuses)
  }
  if (filter?.bookUuid) {
    query = query.where("job.bookUuid", "=", filter.bookUuid)
  }
  if (filter?.jobType) {
    query = query.where("job.type", "=", filter.jobType)
  }
  if (filter?.search) {
    query = query.where("book.title", "like", `%${filter.search}%`)
  }

  const order = filter?.order ?? "asc"
  if (filter?.sort === "title") {
    query = query.orderBy("book.title", order)
  } else if (filter?.sort === "status") {
    query = query.orderBy("job.status", order)
  } else if (filter?.sort === "finishedAt") {
    query = query.orderBy("job.finishedAt", order)
  } else {
    query = query.orderBy("job.position", "asc")
  }
  query = query.orderBy("job.createdAt", "asc").orderBy("job.uuid", "asc")

  const limit = filter?.limit
  const offset = filter?.offset
  const rows = await query
    .$if(limit !== undefined, (qb) => qb.limit(limit ?? 0))
    .$if(offset !== undefined, (qb) => qb.offset(offset ?? 0))
    .execute()

  return rows.map(({ bookTitle, alignment, ...row }) =>
    toDisplayJob(row, bookTitle ?? null, {
      grade: alignment?.grade ?? null,
      score: null,
      sentenceCoverage: alignment?.sentenceCoverage ?? null,
      audioCoverage: alignment?.audioCoverage ?? null,
      reportUuid: alignment?.hasReport ? (alignment.uuid ?? null) : null,
      hasReport: alignment?.hasReport ?? false,
    }),
  )
}

/** The book's most recent job of this type, whatever its status. */
export async function getLatestJobForBook(
  bookUuid: UUID,
  type: JobType,
): Promise<Job | null> {
  const row = await db
    .selectFrom("job")
    .selectAll()
    .where("bookUuid", "=", bookUuid)
    .where("type", "=", type)
    .orderBy("createdAt", "desc")
    .orderBy(sql`rowid`, "desc")
    .limit(1)
    .executeTakeFirst()
  return row ?? null
}

export async function getActiveJobForBook(
  bookUuid: UUID,
  type: JobType,
): Promise<DisplayJob | null> {
  const row = await db
    .selectFrom("job")
    .select("uuid")
    .where("bookUuid", "=", bookUuid)
    .where("type", "=", type)
    .where("status", "in", ACTIVE_JOB_STATUSES)
    .orderBy("createdAt", "desc")
    .limit(1)
    .executeTakeFirst()

  if (!row) {
    return null
  }

  const job = await getDisplayJob(row.uuid)
  if (!job) {
    return null
  }

  return job
}

export async function updateJob(uuid: UUID, patch: JobUpdate): Promise<Job> {
  const { stats, progressEstimate, ...rest } = patch

  const row = await db
    .updateTable("job")
    .set({
      ...rest,
      ...(stats !== undefined && { stats: JSON.stringify(stats) }),
      ...(progressEstimate !== undefined && {
        progressEstimate: JSON.stringify(progressEstimate),
      }),
    })
    .where("uuid", "=", uuid)
    .returningAll()
    .executeTakeFirstOrThrow()

  const display = await getDisplayJob(row.uuid)
  if (display) {
    emit({ type: "jobUpdated", jobUuid: row.uuid, payload: display })
  }

  return row
}

export async function getNextJobPosition(): Promise<number> {
  const row = await db
    .selectFrom("job")
    .select("position")
    .where("status", "in", ACTIVE_JOB_STATUSES)
    .orderBy("position", "desc")
    .limit(1)
    .executeTakeFirst()
  return (row?.position ?? -1) + 1
}

export async function reorderActiveJobs(orderedUuids: UUID[]): Promise<void> {
  await db.transaction().execute(async (tr) => {
    for (const [index, uuid] of orderedUuids.entries()) {
      await tr
        .updateTable("job")
        .set({ position: index })
        .where("uuid", "=", uuid)
        .where("status", "in", ACTIVE_JOB_STATUSES)
        .execute()
    }
  })
  const reordered = await getDisplayJobs({ statuses: ACTIVE_JOB_STATUSES })
  for (const job of reordered) {
    if (!orderedUuids.includes(job.uuid)) continue
    emit({ type: "jobUpdated", jobUuid: job.uuid, payload: job })
  }
}

export async function getFinishedJobStats(
  limit = 100,
): Promise<{ config: RunConfig; restart: RestartMode; stats: JobStats }[]> {
  const rows = await db
    .selectFrom("job")
    .select(["config", "restart", "stats"])
    .where("status", "=", "DONE")
    .where("stats", "is not", null)
    .orderBy("finishedAt", "desc")
    .limit(limit)
    .execute()

  return rows
    .filter(
      (row): row is typeof row & { config: RunConfig; stats: JobStats } =>
        row.config !== null && row.stats !== null,
    )
    .map((row) => ({
      config: row.config,
      restart: row.restart ?? false,
      stats: row.stats,
    }))
}

export function nowTimestamp(): string {
  return new Date().toISOString().replace(/\.\d+/, "")
}
