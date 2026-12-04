import { lstat } from "node:fs/promises"

import { AsyncMutex } from "@esfx/async-mutex"
import { sql } from "kysely"
import type { z } from "zod"

import {
  inspectReadaloud,
  normalizeReadaloudHrefs,
} from "@storyteller/epub/readaloud"

import { fingerprintFile } from "@/assets/library/fingerprint"
import { isInternalReadaloudPath } from "@/assets/readaloud"
import { type BookWithRelations, getBook, updateBook } from "@/database/books"
import { db } from "@/database/connection"
import { getActiveJobForBook } from "@/database/jobs"
import { logger } from "@/logging"
import type { ReadaloudRepairRequestSchemaV2 } from "@/schemas/v2/readaloudRepair"
import type { UUID } from "@/uuid"

import { enqueueBookAlign } from "./distributor"

const DAILY_LIMIT = 3

type RepairRequest = Pick<
  z.infer<typeof ReadaloudRepairRequestSchemaV2>,
  "reason" | "fingerprint"
>

type RepairAttempt = { message: string } & (
  | { outcome: "repairing"; jobUuid: UUID; queuedResync: boolean }
  | { outcome: "fixed" | "device" }
  | { outcome: "unavailable"; limitReached?: true }
)

type RepairLock = { mutex: AsyncMutex; requests: number }

declare global {
  var readaloudRepairLocks: Map<UUID, RepairLock> | undefined
}

const locks = (globalThis.readaloudRepairLocks ??= new Map<UUID, RepairLock>())

async function decideRepair(
  book: BookWithRelations,
  reason: RepairRequest["reason"],
  fingerprint: string | null,
): Promise<RepairAttempt> {
  const { count } = await db
    .selectFrom("readaloudRepairAttempt")
    .select(({ fn }) => fn.countAll<number>().as("count"))
    .where("bookUuid", "=", book.uuid)
    .where("countsTowardLimit", "=", 1)
    .where("createdAt", ">", sql<string>`datetime('now', '-1 day')`)
    .executeTakeFirstOrThrow()
  if (count >= DAILY_LIMIT) {
    return {
      outcome: "unavailable",
      message:
        "This book has reached its narration repair limit. Try again later.",
      limitReached: true,
    }
  }

  if (
    !book.ebook ||
    book.ebook.missing ||
    !book.audiobook ||
    book.audiobook.missing
  ) {
    return {
      outcome: "unavailable",
      message: "Repair needs both the ebook and audiobook.",
    }
  }

  const active = await getActiveJobForBook(book.uuid, "book_align")
  if (active) {
    return {
      outcome: "repairing",
      jobUuid: active.uuid,
      queuedResync: false,
      message:
        active.status === "PAUSED"
          ? "Narration sync is paused in the server queue."
          : "Narration is already syncing.",
    }
  }

  const readaloud = book.readaloud
  const filepath = readaloud?.filepath
  if (filepath && !readaloud.missing && readaloud.status !== "ERROR") {
    const defects = await inspectReadaloud(filepath)
    if (!defects.length) {
      return {
        outcome: "device",
        message:
          "The server's read-aloud passed its checks. The problem appears to be on this device.",
      }
    }
    if (
      defects.every(({ kind }) => kind === "raw-href") &&
      (await isInternalReadaloudPath(book, filepath)) &&
      (await lstat(filepath)).isFile() &&
      (await normalizeReadaloudHrefs(filepath))
    ) {
      const { fingerprint: updatedFingerprint, fileSize } =
        await fingerprintFile(filepath)
      await updateBook(book.uuid, null, {
        readaloud: {
          fingerprint: updatedFingerprint,
          fileSize,
          currentStage: readaloud.currentStage,
        },
      })
      return {
        outcome: "fixed",
        message: "The server fixed the read-aloud. Download it again.",
      }
    }
  }

  if (reason === "device-error") {
    const previous = await db
      .selectFrom("readaloudRepairAttempt")
      .select("uuid")
      .where("bookUuid", "=", book.uuid)
      .where("fingerprint", fingerprint === null ? "is" : "=", fingerprint)
      .where("reason", "=", "device-error")
      .where("queuedResync", "=", 1)
      .executeTakeFirst()
    if (previous) {
      return {
        outcome: "unavailable",
        message:
          "Automatic narration repair has already been tried for this download.",
      }
    }
  }

  const job = await enqueueBookAlign(book.uuid, "sync", {
    repairReadaloud: true,
  })
  return {
    outcome: "repairing",
    jobUuid: job.uuid,
    message: "Narration repair is queued.",
    queuedResync: true,
  }
}

/** Diagnose and record one attempt for a visible book, serializing all entry points. */
export async function repairReadaloud(
  bookUuid: UUID,
  userId: UUID,
  { reason, fingerprint: clientFingerprint }: RepairRequest,
): Promise<RepairAttempt | null> {
  const entry = locks.get(bookUuid) ?? { mutex: new AsyncMutex(), requests: 0 }
  entry.requests++
  locks.set(bookUuid, entry)
  const lock = await entry.mutex.lock()
  try {
    const book = await getBook(bookUuid, userId)
    if (!book) return null

    const fingerprint = clientFingerprint ?? book.readaloud?.fingerprint ?? null
    let attempt: RepairAttempt
    try {
      attempt = await decideRepair(book, reason, fingerprint)
    } catch (error) {
      logger.error({
        msg: "Read-aloud repair failed",
        bookUuid,
        reason,
        err: error,
      })
      attempt = {
        outcome: "unavailable",
        message: "The server could not complete the narration repair.",
      }
    }
    const { outcome } = attempt
    const queuedResync = outcome === "repairing" && attempt.queuedResync
    const limitReached = outcome === "unavailable" && attempt.limitReached
    await db
      .insertInto("readaloudRepairAttempt")
      .values({
        bookUuid,
        fingerprint,
        reason,
        outcome,
        countsTowardLimit: limitReached ? 0 : 1,
        queuedResync: queuedResync ? 1 : 0,
      })
      .execute()
    logger.info({
      msg: "Read-aloud repair attempt",
      bookUuid,
      reason,
      outcome,
      queuedResync,
    })
    return attempt
  } finally {
    lock.unlock()
    if (--entry.requests === 0) locks.delete(bookUuid)
  }
}
