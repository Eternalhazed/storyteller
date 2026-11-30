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
import { withUser } from "@/auth/auth"
import {
  type BookWithRelations,
  getBook,
  getBookUuid,
  updateBook,
} from "@/database/books"
import { db } from "@/database/connection"
import { getActiveJobForBook } from "@/database/jobs"
import { logger } from "@/logging"
import {
  ReadaloudRepairRequestSchemaV2,
  type ReadaloudRepairResponseSchemaV2,
} from "@/schemas/v2/readaloudRepair"
import type { UUID } from "@/uuid"
import { enqueueBookAlign } from "@/work/distributor"

export const dynamic = "force-dynamic"

const DAILY_LIMIT = 3

type Attempt = z.infer<typeof ReadaloudRepairResponseSchemaV2> & {
  countsTowardLimit?: false
  queuedResync?: true
}
type Reason = z.infer<typeof ReadaloudRepairRequestSchemaV2>["reason"]

declare global {
  // eslint-disable-next-line no-var
  var readaloudRepairLocks:
    | Map<UUID, { mutex: AsyncMutex; requests: number }>
    | undefined
}

const locks = (globalThis.readaloudRepairLocks ??= new Map<
  UUID,
  { mutex: AsyncMutex; requests: number }
>())

async function decideRepair(
  book: BookWithRelations,
  reason: Reason,
  fingerprint: string | null,
): Promise<Attempt> {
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
      countsTowardLimit: false,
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

  await enqueueBookAlign(book.uuid, "sync", { repairReadaloud: true })
  return {
    outcome: "repairing",
    message: "Narration repair is queued.",
    queuedResync: true,
  }
}

/**
 * @description Diagnose a failed read-aloud on a visible book. Fix invalid links in place, queue a narration sync if needed, or report that the server file passed its checks. Automatic sync repairs are limited per download; at most three attempts per book count within 24 hours.
 * @pathParams BookIdParamsSchemaV2
 * @body ReadaloudRepairRequestSchemaV2
 * @response ReadaloudRepairResponseSchemaV2
 * @contentType application/json
 * @auth bearer
 * @openapi
 */
export const POST = withUser<Promise<{ bookId: string }>>(
  async (request, context) => {
    const { bookId } = await context.params
    const bookUuid = await getBookUuid(bookId)
    const entry = locks.get(bookUuid) ?? {
      mutex: new AsyncMutex(),
      requests: 0,
    }
    entry.requests++
    locks.set(bookUuid, entry)
    const lock = await entry.mutex.lock()
    try {
      const book = await getBook(bookUuid, request.auth.user.id)
      if (!book) {
        return Response.json(
          { message: `Could not find book with id ${bookId}` },
          { status: 404 },
        )
      }

      const parsed = ReadaloudRepairRequestSchemaV2.safeParse(
        await request.json().catch(() => null),
      )
      if (!parsed.success) {
        return Response.json(
          {
            message: "Invalid read-aloud repair request",
            issues: parsed.error.issues,
          },
          { status: 400 },
        )
      }

      const { reason } = parsed.data
      const fingerprint =
        parsed.data.fingerprint ?? book.readaloud?.fingerprint ?? null
      let attempt: Attempt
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
      const { outcome, message, countsTowardLimit, queuedResync } = attempt
      await db
        .insertInto("readaloudRepairAttempt")
        .values({
          bookUuid,
          fingerprint,
          reason,
          outcome,
          countsTowardLimit: countsTowardLimit === false ? 0 : 1,
          queuedResync: queuedResync ? 1 : 0,
        })
        .execute()
      logger.info({
        msg: "Read-aloud repair attempt",
        bookUuid,
        reason,
        outcome,
        queuedResync: queuedResync ?? false,
      })
      return Response.json({ outcome, message })
    } finally {
      lock.unlock()
      if (--entry.requests === 0) locks.delete(bookUuid)
    }
  },
)
