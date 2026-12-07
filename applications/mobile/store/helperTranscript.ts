import {
  type HelperMessage,
  type HelperTurn,
} from "@storyteller/web/src/recommendations/helper"
import {
  type ConversationLimits,
  NO_LIMITS,
} from "@storyteller/web/src/recommendations/limits"
import {
  type AskCard,
  type AskResult,
  type PickView,
} from "@storyteller/web/src/recommendations/types"

import type { ConversationEntry } from "./helperConversation"

const STATE: Record<AskCard["state"], string> = {
  on_shelf: "on their shelf",
  to_read: "on their To read",
  household: "in the library",
  get: "can be requested",
}

function describeBook({ work, series }: AskCard | PickView): string {
  const author = work.authors[0]
  const place = series ?? work.series
  return [
    work.title,
    author && ` by ${author}`,
    place && ` (${place.name}${place.position ? ` #${place.position}` : ""})`,
  ]
    .filter(Boolean)
    .join("")
}

function describeCard(card: AskCard): string {
  return `${describeBook(card)}, ${STATE[card.state]}`
}

/** What the reader saw under a helper reply, in words the model can use. */
function shown(result: AskResult | null): string | null {
  switch (result?.intent) {
    case "get":
      return [
        ...result.cards.map(describeCard),
        ...result.questions.map(
          (question) =>
            `asked which "${question.asked}": ${question.choices.map(describeCard).join("; ")}`,
        ),
        ...result.notFound.map((title) => `not found: ${title}`),
      ].join("; ")
    case "next":
    case "wish": {
      const what =
        result.intent === "next"
          ? `picks for what to read after ${result.anchor.title}`
          : "picks for this request"
      // Numbered, so "the second one" means what the reader saw second.
      const picks = (result.picks ?? []).map(
        (pick, index) => `${index + 1}. ${describeBook(pick)}`,
      )
      return picks.length ? `${what}: ${picks.join("; ")}` : what
    }
    default:
      return null
  }
}

/**
 * A helper turn as the conversation history sends it back: the reply plus
 * the cards the reader saw, so a follow-up ("the second one in that
 * series") has the titles and authors to work from.
 */
export function helperHistoryText(turn: HelperTurn): string {
  const note = shown(turn.result)
  const text = note ? `${turn.reply}\n[Shown: ${note}]` : turn.reply
  return text.slice(0, 1000)
}

/** The last twenty entries, ready to send. */
export function helperHistory(entries: ConversationEntry[]): HelperMessage[] {
  return entries
    .slice(-20)
    .map((entry) =>
      entry.role === "helper"
        ? { role: "helper", text: helperHistoryText(entry.turn) }
        : { role: "reader", text: entry.text },
    )
}

/** The draft with what was said added to the end, within the field's limit. */
export function withDictation(draft: string, said: string, maxLength: number) {
  return [draft.trim(), said.trim()]
    .filter(Boolean)
    .join(" ")
    .slice(0, maxLength)
}

/**
 * The limits the latest helper turn left active, sent with the next message.
 * A turn saved before a kind of limit existed lacks it; it counts as unset.
 */
export function activeLimits(entries: ConversationEntry[]): ConversationLimits {
  const last = entries.findLast(
    (entry): entry is Extract<ConversationEntry, { role: "helper" }> =>
      entry.role === "helper",
  )
  return { ...NO_LIMITS, ...last?.turn.limits }
}
