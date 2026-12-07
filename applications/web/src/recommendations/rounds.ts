import {
  StructuredCallError,
  type TokenUsage,
  costMicroUsd,
  emptyUsage,
} from "@storyteller/xray"

import { getCatalog } from "@/catalog"
import { primarySeries, seriesFamily, workIdentity } from "@/catalog/normalize"
import { getBook } from "@/database/books"
import {
  type NewPick,
  type RoundRow,
  completeRound,
  createRound,
  ensureReader,
  failRound,
  getAllPicks,
  getRound,
  getRounds,
  getRunningRound,
  getRunningRounds,
  preferencesOf,
  recordRoundCost,
  savePreferences,
  setRoundStage,
  updatePick,
} from "@/database/recommendations"
import { logger } from "@/logging"
import { sendToReader } from "@/requests/push"
import { type UUID } from "@/uuid"

import { getAiConfig } from "./ai"
import {
  type Candidate,
  EvidenceBook,
  alsoKnownAs,
  type FilterContext,
  filterCandidates,
  listCandidates,
  placeInSeries,
  seriesCandidates,
} from "./candidates"
import { sqlTime } from "./clock"
import { type LibrarianPick, runLibrarian } from "./librarian"
import { NO_LIMITS } from "./limits"
import { toPickWork } from "./lookup"
import { type ReaderData, type ReaderProfile, rebuildProfile } from "./reader"
import { uniqueSubjects, withoutSubjects } from "./subjects"
import {
  type Evidence,
  type InterviewAnswers,
  type PickSeries,
  type RecommendationPreferences,
  type RoundKind,
  type RoundTrigger,
  type Section,
  ROUND_REPLACED,
  normalizeSeriesLengths,
} from "./types"
import {
  type DiversityState,
  applyDiversity,
  newDiversityState,
  preferenceLabel,
} from "./weighting"

/** What started a round, stored with it. */
export type RoundInput = {
  answers?: InterviewAnswers
  wish?: string
  anchorBookUuid?: UUID
  /** Set on the automatic retry of a round a restart interrupted. */
  retryOf?: UUID
  /**
   * The reader asked what to read after the anchor book. The automatic
   * round after a finished book never searches the web.
   */
  askedByReader?: boolean
}

export const SECTION_LIMITS: Record<Section, number> = {
  asked: 6,
  finished: 4,
  series: 4,
  lists: 4,
  discover: 6,
}
const DAY_MS = 86_400_000

export class RoundError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "RoundError"
  }
}

function kindOf(trigger: RoundTrigger): RoundKind {
  return trigger === "finished" ? "anchored" : "full"
}

declare global {
  // eslint-disable-next-line no-var
  var recommendationQueue:
    | { pending: UUID[]; running: Promise<void> | null }
    | undefined
}

function queue() {
  globalThis.recommendationQueue ??= { pending: [], running: null }
  return globalThis.recommendationQueue
}

/** Run queued rounds one at a time; on-demand rounds go to the front. */
function enqueue(uuid: UUID, front: boolean): Promise<void> {
  const state = queue()
  if (front) state.pending.unshift(uuid)
  else state.pending.push(uuid)
  state.running ??= (async () => {
    for (let next = state.pending.shift(); next; next = state.pending.shift()) {
      try {
        await runRound(next)
      } catch (error) {
        logger.error({
          msg: "Recommendation round crashed",
          round: next,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    state.running = null
  })()
  return state.running
}

/** Wait for every queued round (tests and the backtest). */
export async function drainRounds(): Promise<void> {
  while (queue().running) await queue().running
}

/**
 * Start a round for a reader. A repeat of a request that is still running
 * (a second tap) returns that round; an automatic round returns whatever is
 * running. A different request from the reader queues its own round, ahead
 * of automatic ones, so they see picks for what they asked. A wish or tune
 * that has not started yet is dropped when the reader refines it, so an older
 * wish never finishes after, and replaces, the newer one.
 */
export async function startRound(
  userId: UUID,
  trigger: RoundTrigger,
  input: RoundInput = {},
): Promise<RoundRow> {
  await ensureReader(userId)
  const onDemand = ON_DEMAND.includes(trigger)
  if (!onDemand) {
    const running = await getRunningRound(userId)
    if (running) return running
  } else {
    const same = (await getRounds(userId, { status: "running" })).find(
      (round) =>
        round.trigger === trigger &&
        JSON.stringify(round.input) === JSON.stringify(input),
    )
    if (same) return same
  }
  if (REFINES.includes(trigger)) await dropQueuedWishes(userId)
  const round = await createRound({
    userId,
    trigger,
    kind: kindOf(trigger),
    input,
  })
  void enqueue(round.uuid, onDemand)
  return round
}

const REFINES: RoundTrigger[] = ["tune", "wish"]

/** A reader's tune and wish rounds still waiting in the queue, not yet run. */
async function dropQueuedWishes(userId: UUID): Promise<void> {
  const state = queue()
  for (const uuid of [...state.pending]) {
    const round = await getRound(uuid)
    if (!round || round.userId !== userId || !REFINES.includes(round.trigger))
      continue
    const at = state.pending.indexOf(uuid)
    if (at === -1) continue
    state.pending.splice(at, 1)
    await failRound(uuid, ROUND_REPLACED)
  }
}

const ON_DEMAND: RoundTrigger[] = [
  "tune",
  "wish",
  "refresh",
  "finished",
  "first",
]

/**
 * At server start: a round still running was cut off. Mark it failed and,
 * once, run it again; the reader keeps seeing the previous picks meanwhile.
 */
export async function recoverInterruptedRounds(): Promise<void> {
  for (const round of await getRunningRounds()) {
    await failRound(round.uuid, "Interrupted by a server restart")
    if (round.input.retryOf) continue
    const retry = await createRound({
      userId: round.userId,
      trigger: round.trigger,
      kind: round.kind,
      input: { ...round.input, retryOf: round.uuid },
    })
    void enqueue(retry.uuid, false)
  }
}

function toPickSeries(candidate: Candidate): PickSeries | null {
  const series = candidate.series
  if (!series) {
    const ref = primarySeries(candidate.work.series)
    return ref
      ? {
          name: ref.name,
          position: ref.position,
          books: null,
          latestReleaseYear: null,
        }
      : null
  }
  return {
    name: series.catalog.name,
    position: series.position,
    books: series.catalog.books.length,
    latestReleaseYear: series.catalog.latestReleaseDate
      ? Number(series.catalog.latestReleaseDate.slice(0, 4))
      : null,
  }
}

/** A pick about to be placed: the candidate and what its card says. */
export type Shown = LibrarianPick & { score: number }

/** Librarian picks in the order it gave them. */
export function inOrder(picks: LibrarianPick[]): Shown[] {
  return picks.map((pick, index) => ({ ...pick, score: -index }))
}

/**
 * Picks for one section, after the round's diversity caps (`taken` carries
 * them across sections), each labelled where it crosses a preference.
 */
export function pickRows(
  items: Shown[],
  section: Section,
  prefs: RecommendationPreferences,
  taken: DiversityState,
  options: { firstRank: number; anchorTitle?: string | null },
): NewPick[] {
  const needsAudio = prefs.format === "listen" || prefs.format === "readalong"
  // "The Long War: Killer of Men" is "Killer of Men": one slot, not two.
  const seen = new Set(taken.identities)
  const fresh: Shown[] = []
  for (const item of items) {
    const names = [item.candidate.identity, ...alsoKnownAs(item.candidate.work)]
    if (names.some((name) => seen.has(name))) continue
    for (const name of names) seen.add(name)
    fresh.push(item)
  }
  const ranked = applyDiversity(
    fresh.map((item) => {
      const name =
        item.candidate.series?.catalog.name ??
        primarySeries(item.candidate.work.series)?.name
      return {
        ...item,
        identity: item.candidate.identity,
        authors: item.candidate.work.authors,
        // One pick per series family, however the catalog splits it.
        seriesKey: name ? seriesFamily(name) : null,
      }
    }),
    SECTION_LIMITS[section],
    taken,
  )
  for (const item of ranked) {
    for (const name of alsoKnownAs(item.candidate.work)) {
      taken.identities.add(name)
    }
  }
  return ranked.map((item, index) => {
    const { candidate } = item
    return {
      workKey: candidate.work.key,
      workIdentity: candidate.identity,
      work: toPickWork(candidate.work),
      section,
      rank: options.firstRank + index,
      fitScore: null,
      adjustedScore: null,
      pill: item.stretch ? "stretch" : candidate.pill,
      // What a near miss misses from the reader's stated limits comes first.
      // Without the catalog's series listing the shape and length are
      // unknown (catalogs omit series for some series books): no label
      // rather than a wrong "Standalone".
      label: item.misses.length
        ? item.misses.map((miss) => miss.label).join(" · ")
        : preferenceLabel(
            {
              seriesBooks: candidate.series?.catalog.books.length ?? null,
              hasAudio: candidate.work.key.startsWith("audible:"),
            },
            {
              seriesShape: candidate.series ? prefs.seriesShape : "either",
              seriesLength: prefs.seriesLength,
              needsAudio,
            },
          ),
      note: candidate.note,
      reason: item.reason.slice(0, 140),
      why: item.why.slice(0, 1000),
      evidence: item.evidence,
      series: toPickSeries(candidate),
      anchorTitle: options.anchorTitle ?? null,
    }
  })
}

function mergedPreferences(
  prefs: RecommendationPreferences,
  answers: InterviewAnswers | undefined,
): RecommendationPreferences {
  if (!answers) return prefs
  const favored = answers.subjects?.length
    ? answers.subjects
    : prefs.favorSubjects
  const avoidSubjects = answers.avoidSubjects?.length
    ? uniqueSubjects([...answers.avoidSubjects, ...prefs.avoidSubjects])
    : prefs.avoidSubjects
  return {
    ...prefs,
    seriesShape: answers.seriesShape ?? prefs.seriesShape,
    seriesLength:
      answers.seriesLength === undefined
        ? prefs.seriesLength
        : normalizeSeriesLengths(answers.seriesLength),
    format: answers.format ?? prefs.format,
    favorSubjects: withoutSubjects(favored, avoidSubjects),
    avoidSubjects,
  }
}

const GOALS: Record<string, string> = {
  continue: "Wants to continue a series they are reading.",
  new: "Wants something new: a new author or series.",
  like: "Wants something like particular books they loved.",
  surprise: "Wants to be surprised.",
}

/** What the reader asked for this time, in their words. */
function requestOf(round: RoundRow): string {
  const answers = round.input.answers
  return [
    round.input.wish ? `Reader asked for: ${round.input.wish}` : null,
    answers?.goal ? GOALS[answers.goal] : null,
    answers?.likedBooks?.length
      ? `Books they loved and want more like: ${answers.likedBooks.join("; ")}`
      : null,
    answers?.freeText ? `In their words: ${answers.freeText}` : null,
    answers?.format === "listen"
      ? "Wants to listen (audiobook)."
      : answers?.format === "readalong"
        ? "Wants to read along with narration."
        : answers?.format === "read"
          ? "Wants to read."
          : null,
  ]
    .filter((line) => !!line)
    .join("\n")
}

/** The reader's own words in a request, all a web search may use. */
function searchableOf(round: RoundRow): string {
  const answers = round.input.answers
  return [round.input.wish, ...(answers?.likedBooks ?? []), answers?.freeText]
    .filter((text) => !!text)
    .join(" ")
}

async function anchorOf(round: RoundRow, data: ReaderData) {
  const uuid = round.input.anchorBookUuid
  if (!uuid) return null
  const book = await getBook(uuid, round.userId)
  if (!book) return null
  const authors = book.authors.map((author) => author.name)
  const mine = data.byIdentity.get(workIdentity(book.title, authors))
  return {
    title: book.title,
    author: authors[0] ?? "",
    rating: mine?.rating ?? book.userBookRating?.rating ?? null,
    seriesName: book.series[0]?.name ?? null,
  }
}

/** Series continuations, by code: the reason is the reader's own progress. */
function seriesShown(candidates: Candidate[]): Shown[] {
  return candidates.map((candidate) => {
    const series = candidate.series
    const name = series?.catalog.name ?? ""
    const position = series?.position ?? ""
    return {
      candidate,
      reason:
        candidate.pill === "new"
          ? `New in ${name}: book ${position}, out ${candidate.work.releaseDate}`
          : `Next in ${name}: book ${position}`,
      why: candidate.evidence
        .map((fact: Evidence) => `${fact.text}.`)
        .join(" "),
      evidence: candidate.evidence,
      stretch: false,
      misses: [],
      score: candidate.prior,
    }
  })
}

/** Books the reader listed themselves, by code. */
function listShown(candidates: Candidate[]): Shown[] {
  return candidates.map((candidate) => ({
    candidate,
    reason: candidate.evidence[0]?.text ?? "On your list",
    why: candidate.note ?? "You listed it yourself, and it is still unread.",
    evidence: candidate.evidence,
    stretch: false,
    misses: [],
    score: candidate.prior,
  }))
}

/** The sections code fills: the reader's series and their own lists. */
async function standing(
  profile: ReaderProfile,
  data: ReaderData,
  filter: FilterContext,
  evidence: EvidenceBook,
) {
  const catalog = getCatalog()
  const [series, lists] = await Promise.all([
    seriesCandidates(profile, data, catalog, evidence),
    listCandidates(data, catalog, evidence).then((found) =>
      placeInSeries(found, catalog, data),
    ),
  ])
  const kept = filterCandidates([...series, ...lists], filter)
  const bySection = (section: Section) =>
    kept.kept
      .filter((candidate) => candidate.section === section)
      .sort((a, b) => b.prior - a.prior)
  return {
    series: seriesShown(bySection("series")),
    lists: listShown(bySection("lists")),
    ignoredTwice: kept.ignoredTwice,
  }
}

const WEEKLY_REQUEST = `Weekly picks: books new to this reader. Mostly authors and series they have not read that fit their taste, a couple of unread books by authors they love, and at most one stretch outside their usual subjects. Nothing from their series in progress or their own lists.`

/** The weekly request as a pick may cite it: what it looked for. */
const NEW_TO_YOU_FACT = "New to you: authors and series you have not read"

/** Run one round from its stored input to its stored picks. */
export async function runRound(uuid: UUID): Promise<void> {
  const round = await getRound(uuid)
  if (!round || round.status !== "running") return
  let usage: TokenUsage = emptyUsage()
  const spend = { searchMicroUsd: 0 }
  const ai = await getAiConfig()
  try {
    if (!ai) throw new RoundError("Recommendations need an Anthropic API key")
    const reader = await ensureReader(round.userId)
    const answers = round.input.answers
    const prefs = mergedPreferences(preferencesOf(reader), answers)
    if (answers?.saveAsUsual) await savePreferences(round.userId, prefs)

    const { profile, data } = await rebuildProfile(round.userId, prefs)
    await setRoundStage(uuid, "finding")
    const evidence = new EvidenceBook()
    const filter: FilterContext = {
      data,
      profile,
      avoidSubjects: prefs.avoidSubjects,
      restIgnored: round.trigger === "weekly",
    }
    const taken = newDiversityState()
    const picks: NewPick[] = []
    const ignoredTwice: string[] = []
    const place = (
      items: Shown[],
      section: Section,
      anchorTitle: string | null = null,
    ) => {
      picks.push(
        ...pickRows(items, section, prefs, taken, {
          firstRank: picks.length + 1,
          anchorTitle,
        }),
      )
    }
    const librarian = async (
      request: string,
      section: Section,
      searchable: string | null,
      requestFact: string | null,
    ) => {
      const count =
        SECTION_LIMITS[section] -
        picks.filter((pick) => pick.section === section).length
      if (count <= 0) return []
      await setRoundStage(uuid, "verifying")
      try {
        const answer = await runLibrarian({
          userId: round.userId,
          ai,
          data,
          profile,
          prefs,
          messages: [{ role: "reader", text: request }],
          requestFact,
          chat: false,
          count,
          searchable,
          restIgnored: filter.restIgnored,
          exclude: picks.map((pick) => pick.work.title),
          spend,
          limits: NO_LIMITS,
        })
        usage = answer.usage
        ignoredTwice.push(...answer.ignoredTwice)
        return inOrder(answer.picks)
      } catch (error) {
        if (error instanceof StructuredCallError) usage = error.usage
        throw error
      }
    }

    if (round.kind === "anchored") {
      const anchor = await anchorOf(round, data)
      if (!anchor) {
        throw new RoundError("The finished book is no longer in your library")
      }
      if (anchor.seriesName) {
        const next = await seriesCandidates(
          profile,
          data,
          getCatalog(),
          evidence,
          (series) => series.name === anchor.seriesName,
        )
        const kept = filterCandidates(next, filter).kept
        place(seriesShown(kept), "finished", anchor.title)
      }
      const rated =
        anchor.rating != null ? ` and rated it ${anchor.rating}/5` : ""
      const found = await librarian(
        `The reader just finished ${anchor.title} by ${anchor.author}${rated}. Recommend what to read next.`,
        "finished",
        round.input.askedByReader ? `${anchor.title} ${anchor.author}` : null,
        `You finished ${anchor.title}${rated}`,
      )
      place(found, "finished", anchor.title)
    } else if (round.trigger === "tune" || round.trigger === "wish") {
      place(
        await librarian(
          requestOf(round) || "Something new",
          "asked",
          searchableOf(round),
          requestOf(round) ? null : "You asked for something new",
        ),
        "asked",
      )
      if (!picks.length) {
        throw new RoundError(
          "Nothing in the catalog fit what you asked. Try saying it another way.",
        )
      }
    } else {
      const shelves = await standing(profile, data, filter, evidence)
      ignoredTwice.push(...shelves.ignoredTwice)
      place(shelves.series, "series")
      place(shelves.lists, "lists")
      place(
        await librarian(WEEKLY_REQUEST, "discover", null, NEW_TO_YOU_FACT),
        "discover",
      )
    }

    await setRoundStage(uuid, "ranking")
    await completeRound(uuid, round.userId, picks, {
      model: ai.model,
      ...usage,
      costMicroUsd: costMicroUsd(ai.model, usage) + spend.searchMicroUsd,
    })
    if (ignoredTwice.length) await restIgnored(round.userId, ignoredTwice)
    if (round.trigger === "weekly" && prefs.notifyNewPicks && picks.length) {
      const first = (await getAllPicks(round.userId)).find(
        (pick) => pick.roundUuid === uuid,
      )
      if (first) {
        await sendToReader(round.userId, {
          title: `${picks.length} new picks for you`,
          body: picks
            .slice(0, 3)
            .map((pick) => pick.work.title)
            .join(", "),
          data: { recommendationUuid: first.uuid },
          channel: "recommendations",
        })
      }
    }
    logger.info({
      msg: "Recommendation round finished",
      round: uuid,
      trigger: round.trigger,
      picks: picks.length,
    })
  } catch (error) {
    const message =
      error instanceof RoundError
        ? error.message
        : "Something went wrong while picking books"
    logger.warn({
      msg: "Recommendation round failed",
      round: uuid,
      error: error instanceof Error ? error.message : String(error),
    })
    if (ai) {
      await recordRoundCost(uuid, {
        model: ai.model,
        costMicroUsd: costMicroUsd(ai.model, usage) + spend.searchMicroUsd,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
      })
    }
    await failRound(uuid, message)
  }
}

/** Picks left alone in two weekly rounds in a row rest for four weeks. */
async function restIgnored(userId: UUID, identities: string[]): Promise<void> {
  const until = sqlTime(Date.now() + 28 * DAY_MS)
  const latest = new Map<string, UUID>()
  for (const pick of await getAllPicks(userId)) {
    if (
      identities.includes(pick.workIdentity) &&
      !latest.has(pick.workIdentity)
    ) {
      latest.set(pick.workIdentity, pick.uuid)
    }
  }
  for (const uuid of latest.values())
    await updatePick(uuid, { restedUntil: until })
}
