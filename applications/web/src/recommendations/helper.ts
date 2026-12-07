import { z } from "zod"

import { StructuredCallError, costMicroUsd } from "@storyteller/xray"

import { type PickTrace, type ToolCallTrace, recordHelperTrace } from "@/audit"
import { db } from "@/database/connection"
import {
  completeRound,
  createRound,
  getPicksOfRounds,
  getReader,
  getRound,
  preferencesOf,
} from "@/database/recommendations"
import { type UUID } from "@/uuid"

import { type AiConfig } from "./ai"
import { type LibrarianAnswer, runLibrarian } from "./librarian"
import {
  type ConversationLimits,
  NO_LIMITS,
  conversationLimitsSchema,
  fitText,
} from "./limits"
import { libraryBook } from "./lookup"
import { buildProfile, isColdStart, loadReaderData } from "./reader"
import { SECTION_LIMITS, inOrder, pickRows } from "./rounds"
import { clearFinishWindow } from "./triggers"
import { type AskResult, type RecommendationsConfig } from "./types"
import { budgetSpent, toPickView, toRoundView } from "./views"
import { newDiversityState } from "./weighting"

export type HelperConfig = RecommendationsConfig & {
  helperEnabled: boolean
  speechEnabled: boolean
}

const messageSchema = z.object({
  role: z.enum(["reader", "helper"]),
  text: z.string().trim().min(1).max(1000),
})
export type HelperMessage = z.infer<typeof messageSchema>
export const helperRequestSchema = z.object({
  messages: z
    .array(messageSchema)
    .min(1)
    .max(20)
    .refine(
      (messages) => messages.at(-1)?.role === "reader",
      "The last message must be from the reader",
    ),
  /** The limits the last helper turn returned, carried to this one. */
  limits: conversationLimitsSchema.optional(),
})

export type HelperTurn = {
  reply: string
  chips: string[]
  result: AskResult | null
  /**
   * Limits active after this turn; the app sends them back with the next
   * message. Absent from turns a device saved before limits existed.
   */
  limits?: ConversationLimits
}

const STARTERS = [
  "Start a new series",
  "A standalone",
  "Something different",
  "I just finished…",
] as const

const NOTHING_FIT =
  "I couldn’t find books in the catalog that fit. Try saying it another way."

export async function openHelper(userId: UUID): Promise<HelperTurn> {
  const prefs = preferencesOf(await getReader(userId))
  const data = await loadReaderData(userId, prefs)
  const profile = buildProfile(data)
  const chips: string[] = [...STARTERS]
  if (!isColdStart(data)) {
    const series =
      data.books.find((book) => book.status === "reading" && book.series)
        ?.series?.name ??
      profile.series.find((each) => each.state !== "dropped")?.name
    const loved = profile.lovedBooks.find((book) => book.rating === 5)
    const personalized = [
      series ? `Next in ${series}` : "",
      loved ? `More like ${loved.title}` : "",
    ].filter((chip) => chip.length > 0 && chip.length <= 100)
    chips.splice(1, 0, ...personalized)
  }
  return {
    reply:
      "What are you in the mood to read? Pick a starting point or tell me in your own words.",
    chips,
    result: null,
    limits: NO_LIMITS,
  }
}

async function chargeTurn(userId: UUID, costMicrousd: number) {
  await db.insertInto("helperTurn").values({ userId, costMicrousd }).execute()
}

/**
 * What a web search may contain: the reader's own messages and the cards
 * they were shown, never anything else from their history.
 */
function readerWords(messages: HelperMessage[]): string {
  return messages
    .map((message) =>
      message.role === "reader"
        ? message.text
        : (message.text.split("[Shown: ")[1] ?? ""),
    )
    .join("\n")
}

/**
 * Keep the picks as a finished round, so they can be saved, turned down
 * and found again under Discover; the chat shows them at once.
 */
async function savePicks(
  userId: UUID,
  ai: AiConfig,
  messages: HelperMessage[],
  answer: LibrarianAnswer,
): Promise<AskResult | null> {
  const finished = answer.finished
  const mine = finished ? await libraryBook(userId, finished) : null
  if (mine) await clearFinishWindow(userId).catch(() => undefined)
  const section = mine ? "finished" : "asked"
  const prefs = preferencesOf(await getReader(userId))
  const rows = pickRows(
    inOrder(answer.picks).map((pick) => ({
      ...pick,
      candidate: { ...pick.candidate, section },
    })),
    section,
    prefs,
    newDiversityState(),
    { firstRank: 1, anchorTitle: mine?.title ?? null },
  )
  if (!rows.length) return null
  const lastWords = messages.at(-1)?.text ?? ""
  const round = await createRound({
    userId,
    trigger: mine ? "finished" : "wish",
    kind: mine ? "anchored" : "full",
    input: mine
      ? { anchorBookUuid: mine.bookUuid, askedByReader: true }
      : { wish: lastWords },
  })
  // The turn's spend is the helper's; the round holds only the picks.
  await completeRound(round.uuid, userId, rows, {
    model: ai.model,
    inputTokens: 0,
    outputTokens: 0,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    costMicroUsd: 0,
  })
  const saved = await getRound(round.uuid)
  if (!saved) return null
  const view = toRoundView(saved)
  const picks = (await getPicksOfRounds([round.uuid])).map(toPickView)
  if (finished) {
    return {
      intent: "next",
      round: view,
      picks,
      anchor: mine ?? { bookUuid: null, title: finished.title, read: true },
    }
  }
  return { intent: "wish", round: view, picks }
}

export async function answerHelper(
  userId: UUID,
  ai: AiConfig,
  messages: HelperMessage[],
  carried: ConversationLimits = NO_LIMITS,
): Promise<HelperTurn> {
  if (await budgetSpent(ai)) {
    return {
      reply:
        "Reading helper has reached its monthly budget. It will be back next month.",
      chips: [],
      result: null,
      limits: carried,
    }
  }

  const prefs = preferencesOf(await getReader(userId))
  const data = await loadReaderData(userId, prefs)
  const spend = { searchMicroUsd: 0 }
  const toolCalls: ToolCallTrace[] = []
  const readerText = messages.at(-1)?.text ?? ""
  let answer: LibrarianAnswer
  try {
    answer = await runLibrarian({
      userId,
      ai,
      data,
      profile: buildProfile(data),
      prefs,
      messages,
      requestFact: null,
      chat: true,
      count: SECTION_LIMITS.asked,
      searchable: readerWords(messages),
      restIgnored: false,
      exclude: [],
      spend,
      toolCalls,
      limits: carried,
    })
  } catch (error) {
    const cost =
      (error instanceof StructuredCallError
        ? costMicroUsd(ai.model, error.usage)
        : 0) + spend.searchMicroUsd
    if (error instanceof StructuredCallError || spend.searchMicroUsd) {
      await chargeTurn(userId, cost)
    }
    await recordHelperTrace(userId, {
      readerText,
      reply: null,
      limits: carried,
      model: ai.model,
      toolCalls,
      dropped: [],
      picks: [],
      costMicrousd: cost,
      error: error instanceof Error ? error.message : String(error),
    })
    throw error
  }
  const cost = costMicroUsd(ai.model, answer.usage) + spend.searchMicroUsd
  await chargeTurn(userId, cost)

  const result =
    answer.show === "picks"
      ? await savePicks(userId, ai, messages, answer)
      : answer.found
  const shownViews =
    result?.intent === "next" || result?.intent === "wish"
      ? (result.picks ?? [])
      : []
  // What each pick shown misses of the reader's limits, by catalog key.
  const misses = new Map(
    answer.picks.map((pick) => [pick.candidate.work.key, pick.misses]),
  )
  const close = shownViews.flatMap(
    (view) => misses.get(view.work.key)?.[0]?.noun ?? [],
  )
  // Picks promised but none survived the checks: say so, not "here they are".
  const fit =
    answer.show === "picks"
      ? fitText({
          fits: shownViews.length - close.length,
          close,
          limits: answer.limits,
          dropped: answer.dropped.length,
          maxPicks: SECTION_LIMITS.asked,
        })
      : null
  const reply =
    answer.show === "picks" && !result && !fit
      ? NOTHING_FIT
      : [answer.reply.trim(), fit].filter(Boolean).join(" ")
  const offered = [
    ...new Set(answer.chips.map((chip) => chip.trim()).filter(Boolean)),
  ]
  const chips =
    // After acting, the model often offers nothing; keep a way forward.
    offered.length || !result ? offered : FOLLOW_UPS[result.intent]
  const shownPicks: PickTrace[] =
    result?.intent === "get"
      ? result.cards.map(({ work }) => ({
          title: work.title,
          authors: work.authors,
          key: work.key,
          label: null,
        }))
      : shownViews.map(({ work, label }) => ({
          title: work.title,
          authors: work.authors,
          key: work.key,
          label,
        }))
  await recordHelperTrace(userId, {
    readerText,
    reply,
    limits: answer.limits,
    model: ai.model,
    toolCalls,
    dropped: [...answer.dropped, ...answer.skipped],
    picks: shownPicks,
    costMicrousd: cost,
    error: null,
  })
  return { reply, chips, result, limits: answer.limits }
}

const FOLLOW_UPS: Record<AskResult["intent"], string[]> = {
  get: ["More like this", "Something different"],
  next: ["Something different", "Narrow it down"],
  wish: ["Something different", "Narrow it down"],
  unclear: [],
}

const UNCLEAR =
  'Try a title ("The Gates of Rome"), a book you finished ("I just finished Post Captain") or what you are in the mood for ("something like Sharpe but at sea").'

/** One message, one answer: the Ask box of older app versions. */
export async function askOnce(
  userId: UUID,
  ai: AiConfig,
  text: string,
): Promise<AskResult> {
  const turn = await answerHelper(userId, ai, [{ role: "reader", text }])
  return turn.result ?? { intent: "unclear", message: turn.reply || UNCLEAR }
}
