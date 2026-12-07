import { sql } from "kysely"

import { db } from "@/database/connection"
import { logger } from "@/logging"
import { type ConversationLimits } from "@/recommendations/limits"
import { type RankedRelease, type Recommendation } from "@/requests/ranking"
import { type ChosenWork } from "@/requests/types"
import { type UUID } from "@/uuid"

/** Traces and release snapshots are deleted once this old. */
export const AUDIT_RETENTION_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000
/** Room for a reply or an error; longer text is cut. */
const TEXT_LIMIT = 4000
/** What a tool call's result is kept as: enough to see what came back. */
const RESULT_LIMIT = 300

/** One tool the helper's model called, and what it got back. */
export type ToolCallTrace = {
  name: string
  /** The input the model gave, as validated. */
  input: unknown
  /** The start of the result the model read. */
  result: string
  error: string | null
}

/** A book the model picked that the server left out, and why. */
export type DroppedTrace = { title: string; reason: string }

/**
 * A pick shown, with its card label: for a near miss, the limits it misses
 * ("Standalone", "Ebook only"), which are kept as labels rather than drops.
 */
export type PickTrace = {
  title: string
  authors: string[]
  key: string
  label: string | null
}

/** One release as the request picker listed it. */
export type ReleaseTrace = {
  source: string
  id: string
  title: string
  seeders: number
  fileTypes: string[] | null
  /** Why it could not be picked, or null. */
  excluded: string | null
  flags: string[]
}

export type RecommendedTrace = {
  ebook: { source: string; id: string } | null
  audio: { source: string; id: string } | null
  reasons: string[]
}

export type HelperTraceInput = {
  /** The reader's latest message. */
  readerText: string
  reply: string | null
  /** The limits in force after the turn. */
  limits: ConversationLimits
  model: string
  toolCalls: ToolCallTrace[]
  dropped: DroppedTrace[]
  picks: PickTrace[]
  costMicrousd: number
  /** Why the turn failed, when it did. */
  error: string | null
}

function clip(text: string, length: number): string {
  return text.length <= length ? text : `${text.slice(0, length - 1)}…`
}

/** The start of a tool's result, on one line. */
export function summarizeToolResult(text: string): string {
  return clip(text.replace(/\s+/g, " ").trim(), RESULT_LIMIT)
}

/**
 * Keep what one helper turn did, for this reader only. A trace that cannot
 * be written is logged; the reader's turn goes on.
 */
export async function recordHelperTrace(
  userId: UUID,
  trace: HelperTraceInput,
): Promise<void> {
  try {
    await db
      .insertInto("helperTrace")
      .values({
        userId,
        readerText: clip(trace.readerText, TEXT_LIMIT),
        reply: trace.reply === null ? null : clip(trace.reply, TEXT_LIMIT),
        limits: JSON.stringify(trace.limits),
        model: trace.model,
        toolCalls: JSON.stringify(trace.toolCalls),
        dropped: JSON.stringify(trace.dropped),
        picks: JSON.stringify(trace.picks),
        costMicrousd: trace.costMicrousd,
        error: trace.error === null ? null : clip(trace.error, TEXT_LIMIT),
      })
      .execute()
  } catch (error) {
    logger.warn({
      msg: "Could not keep a trace of a reading helper turn",
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

function releaseTrace(release: RankedRelease): ReleaseTrace {
  return {
    source: release.source,
    id: release.id,
    title: release.title,
    seeders: release.seeders,
    fileTypes: release.facts.fileTypes?.value ?? null,
    excluded: release.excluded,
    flags: release.flags,
  }
}

/**
 * Keep the release list the request picker showed this reader, and the pair
 * it recommended. A snapshot that cannot be written is logged; the search
 * answers anyway.
 */
export async function recordReleaseSearch(
  userId: UUID,
  work: ChosenWork,
  ebooks: RankedRelease[],
  audios: RankedRelease[],
  recommendation: Recommendation,
): Promise<void> {
  const ref = (release: RankedRelease | null) =>
    release && { source: release.source, id: release.id }
  const recommended: RecommendedTrace = {
    ebook: ref(recommendation.ebook),
    audio: ref(recommendation.audio),
    reasons: recommendation.reasons,
  }
  try {
    await db
      .insertInto("releaseSearchSnapshot")
      .values({
        userId,
        work: JSON.stringify(work),
        ebooks: JSON.stringify(ebooks.map(releaseTrace)),
        audios: JSON.stringify(audios.map(releaseTrace)),
        recommended: JSON.stringify(recommended),
      })
      .execute()
  } catch (error) {
    logger.warn({
      msg: "Could not keep a snapshot of a release search",
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/** One reader's traces and release snapshots, newest first. */
export async function getAuditTrail(userId: UUID, limit: number) {
  const [helperTurns, releaseSearches] = await Promise.all([
    db
      .selectFrom("helperTrace")
      .selectAll()
      .where("userId", "=", userId)
      .orderBy("createdAt", "desc")
      .orderBy(sql`rowid`, "desc")
      .limit(limit)
      .execute(),
    db
      .selectFrom("releaseSearchSnapshot")
      .selectAll()
      .where("userId", "=", userId)
      .orderBy("createdAt", "desc")
      .orderBy(sql`rowid`, "desc")
      .limit(limit)
      .execute(),
  ])
  return { helperTurns, releaseSearches }
}

/** Delete traces and snapshots older than the retention period. */
export async function pruneAuditTrail(): Promise<void> {
  const cutoff = sql<string>`datetime('now', ${`-${AUDIT_RETENTION_DAYS} days`})`
  await db.deleteFrom("helperTrace").where("createdAt", "<", cutoff).execute()
  await db
    .deleteFrom("releaseSearchSnapshot")
    .where("createdAt", "<", cutoff)
    .execute()
}

async function runAuditPruning() {
  try {
    await pruneAuditTrail()
  } catch (err) {
    logger.error({ err }, "Audit trail pruning failed")
  }
}

/** Prune at start-up and once a day. */
export function startAuditPruning() {
  void runAuditPruning()
  setInterval(() => void runAuditPruning(), DAY_MS).unref()
}
