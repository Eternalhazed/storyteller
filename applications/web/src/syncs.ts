import { sql } from "kysely"
import { jsonObjectFrom } from "kysely/helpers/sqlite"

import { sqlNow } from "@/database/bookRequests"
import { db } from "@/database/connection"
import { bookVisibleTo } from "@/database/shelfFilter"
import { ACTIVE_JOB_STATUSES } from "@/jobStatuses"
import { type UUID } from "@/uuid"
import { syncProgress } from "@/work/syncProgress"

export type ReaderSync = {
  bookUuid: UUID
  title: string
  coverPath: string | null
  status: "queued" | "syncing" | "paused" | "failed"
  overall: number
  stageLabel: string | null
  etaSeconds: number | null
  error: string | null
  /** The sync job shown, or null for a read-along without one. */
  jobUuid: UUID | null
  /**
   * The reader hid this sync from Home's activity strip. It keeps running
   * and stays in Book activity; a newer sync of the book shows again.
   */
  hiddenFromHome: boolean
}

const jobStatus = {
  QUEUED: "queued",
  RUNNING: "syncing",
  PAUSED: "paused",
  ERROR: "failed",
  DONE: null,
  CANCELED: null,
} as const

const readaloudStatus = {
  QUEUED: "queued",
  PROCESSING: "syncing",
  ERROR: "failed",
  CREATED: null,
  STOPPED: null,
  ALIGNED: null,
} as const

const statusOrder = { syncing: 0, queued: 1, paused: 2, failed: 3 }

export async function getReaderSyncs(userId: UUID): Promise<ReaderSync[]> {
  // Read visibility, request ownership, and sync state together so changes to
  // one cannot race a separate lookup of another.
  const rows = await db
    .selectFrom("book")
    .where((eb) => bookVisibleTo(eb, "book.uuid", userId))
    .where("book.uuid", "in", (eb) =>
      eb
        .selectFrom("position")
        .select("position.bookUuid")
        .where("position.userId", "=", userId)
        .unionAll(
          eb
            .selectFrom("progression")
            .select("progression.bookUuid")
            .where("progression.userId", "=", userId),
        )
        .unionAll(
          eb
            .selectFrom("bookRequest")
            .select("bookRequest.bookUuid")
            .where("bookRequest.userId", "=", userId)
            .where("bookRequest.closedAt", "is not", null),
        ),
    )
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("bookRequest")
            .select("bookRequest.uuid")
            .whereRef("bookRequest.bookUuid", "=", "book.uuid")
            .where("bookRequest.userId", "=", userId)
            .where("bookRequest.closedAt", "is", null),
        ),
      ),
    )
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("readaloud")
            .select("readaloud.uuid")
            .whereRef("readaloud.bookUuid", "=", "book.uuid")
            .where("readaloud.status", "=", "ALIGNED"),
        ),
      ),
    )
    .select((eb) => [
      "book.uuid as bookUuid",
      "book.title",
      jsonObjectFrom(
        eb
          .selectFrom("job")
          .select([
            "uuid",
            "status",
            "stage",
            "progress",
            "startedAt",
            "progressEstimate",
            "error",
          ])
          .whereRef("job.bookUuid", "=", "book.uuid")
          .where("job.type", "=", "book_align")
          // Take active work first, but otherwise check the latest job of any
          // status; filtering for ERROR here would surface stale failures.
          .orderBy((eb) => eb("job.status", "in", ACTIVE_JOB_STATUSES), "desc")
          .orderBy("job.createdAt", "desc")
          .orderBy(sql`job.rowid`, "desc")
          .limit(1),
      ).as("job"),
      jsonObjectFrom(
        eb
          .selectFrom("readaloud")
          .select(["status", "currentStage", "stageProgress", "coverImageUuid"])
          .whereRef("readaloud.bookUuid", "=", "book.uuid"),
      ).as("readaloud"),
      jsonObjectFrom(
        eb
          .selectFrom("homeHiddenSync")
          .select("homeHiddenSync.jobUuid")
          .whereRef("homeHiddenSync.bookUuid", "=", "book.uuid")
          .where("homeHiddenSync.userId", "=", userId),
      ).as("hidden"),
      eb
        .exists(
          eb
            .selectFrom("ebook")
            .select("ebook.uuid")
            .whereRef("ebook.bookUuid", "=", "book.uuid")
            .where("ebook.coverImageUuid", "is not", null),
        )
        .as("hasEbookCover"),
      eb
        .exists(
          eb
            .selectFrom("audiobook")
            .select("audiobook.uuid")
            .whereRef("audiobook.bookUuid", "=", "book.uuid")
            .where("audiobook.coverImageUuid", "is not", null),
        )
        .as("hasAudioCover"),
    ])
    .orderBy("book.title")
    .orderBy("book.uuid")
    .execute()

  const syncs: Promise<ReaderSync>[] = []
  for (const row of rows) {
    const {
      bookUuid,
      title,
      job,
      readaloud,
      hidden,
      hasEbookCover,
      hasAudioCover,
    } = row
    const source = job ?? readaloud
    const status = job
      ? jobStatus[job.status]
      : readaloud && readaloudStatus[readaloud.status]
    if (!source || !status) continue

    // Use the book route so cover fetches check the reader's current access.
    const cover = `/api/v2/books/${bookUuid}/cover`
    const coverPath =
      hasEbookCover || readaloud?.coverImageUuid
        ? cover
        : hasAudioCover
          ? `${cover}?audio=true`
          : null
    syncs.push(
      syncProgress(source).then(({ overall, stageLabel, etaSeconds }) => ({
        bookUuid,
        title,
        coverPath,
        status,
        overall,
        stageLabel,
        etaSeconds,
        error: job?.error ?? null,
        jobUuid: job?.uuid ?? null,
        hiddenFromHome: !!hidden && hidden.jobUuid === (job?.uuid ?? null),
      })),
    )
  }
  return (await Promise.all(syncs)).sort(
    (a, b) => statusOrder[a.status] - statusOrder[b.status],
  )
}

/**
 * Hide syncs from the reader's Home, or show them there again. Each names
 * the job the reader saw, so a newer sync of the book shows again. Only
 * books the reader can see are hidden; the syncs themselves never change.
 */
export async function setSyncsHiddenFromHome(
  userId: UUID,
  syncs: { bookUuid: UUID; jobUuid: UUID | null }[],
  hidden: boolean,
): Promise<void> {
  if (!syncs.length) return
  const bookUuids = syncs.map((sync) => sync.bookUuid)
  if (!hidden) {
    await db
      .deleteFrom("homeHiddenSync")
      .where("userId", "=", userId)
      .where("bookUuid", "in", bookUuids)
      .execute()
    return
  }
  const visible = new Set(
    (
      await db
        .selectFrom("book")
        .select("book.uuid")
        .where("book.uuid", "in", bookUuids)
        .where((eb) => bookVisibleTo(eb, "book.uuid", userId))
        .execute()
    ).map((book) => book.uuid),
  )
  const rows = syncs.filter((sync) => visible.has(sync.bookUuid))
  if (!rows.length) return
  await db
    .insertInto("homeHiddenSync")
    .values(rows.map((sync) => ({ ...sync, userId })))
    .onConflict((oc) =>
      oc.columns(["userId", "bookUuid"]).doUpdateSet((eb) => ({
        jobUuid: eb.ref("excluded.jobUuid"),
        hiddenAt: sqlNow(),
      })),
    )
    .execute()
}
