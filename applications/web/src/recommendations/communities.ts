import { z } from "zod"

import { cacheTtl, cachedList, readCached, storeCached } from "@/catalog/cache"
import { normalizeText } from "@/catalog/normalize"

import {
  FALLBACK_GENERAL,
  SUBREDDIT_NAME,
  communityDetails,
  searchCommunities,
} from "./reddit"
import seed from "./subreddits.json"

/** Genre, author, series and topic communities searched at most. */
export const MAX_NICHE = 3
const MAX_GENERAL = 2
/** A community found by search must be this busy to be searched. */
const DISCOVERED_CONTRIBUTIONS = 100
/** Listed communities whose activity one scheduler tick checks. */
const CHECKS_PER_TICK = 10
const STATUS = "reddit-status:"
const READING =
  /\b(books?|reading|readers?|novels?|literature|fiction|authors?)\b/i
const NONFICTION = /\bnon-?fiction\b/i
/** Ways readers write what the tags spell one way. */
const ALIASES: [RegExp, string][] = [
  [/\b(wwi|world war (i|one|1)|first world war|great war)\b/, "ww1"],
  [/\b(wwii|world war (ii|two|2)|second world war)\b/, "ww2"],
  [/\b(sci fi|scifi)\b/, "science fiction"],
]

/**
 * Too quiet for a request that only shares its genre: under 10 posts and
 * comments a week, or under 1,500 weekly visitors when contributions are
 * not published. The directory's own bar for a listed community.
 */
function isQuiet(
  weeklyContributions: number | null | undefined,
  weeklyVisitors: number | null | undefined,
): boolean {
  return weeklyContributions != null
    ? weeklyContributions < 10
    : (weeklyVisitors ?? 0) < 1500
}

const tags = z.array(z.string()).default([])
const CommunitySchema = z.object({
  name: z.string().regex(SUBREDDIT_NAME),
  /**
   * general: any book request; genre, author, series: readers of one;
   * topic: a subject community (ancientrome, ww1) whose members answer
   * reading requests, though it is not about books.
   */
  kind: z.enum(["general", "genre", "author", "series", "topic"]),
  genres: tags,
  subgenres: tags,
  authors: tags,
  series: tags,
  members: z.number().nullish(),
  weeklyVisitors: z.number().nullish(),
  weeklyContributions: z.number().nullish(),
  verifiedAt: z.string(),
})
export const DirectorySchema = z.object({
  subreddits: z.array(CommunitySchema),
})
export type Community = z.output<typeof CommunitySchema>

declare global {
  // eslint-disable-next-line no-var
  var redditCommunities: Community[] | undefined
}

/** The verified reading communities, loaded once from the seed file. */
export function communityDirectory(): Community[] {
  return (globalThis.redditCommunities ??=
    DirectorySchema.parse(seed).subreddits)
}

/** Swapped in by tests; undefined loads the seed file again. */
export function setCommunitiesForTests(communities: Community[] | undefined) {
  globalThis.redditCommunities = communities
}

/** `phrase` appears in normalized `text` as whole words. */
function mentions(text: string, phrase: string): boolean {
  const words = normalizeText(phrase)
  return words !== "" && ` ${text} `.includes(` ${words} `)
}

export type CommunityChoice = {
  /** Author, series and genre communities, best match first. */
  niche: string[]
  /** Topic communities, searched for book posts, after the niche ones. */
  topics: string[]
  general: string[]
  /** Genres the reader asked about that no listed community covers. */
  uncovered: string[]
}

/**
 * The communities to search for a request, at most three besides the two
 * busiest general ones. Author and series communities come first, and only
 * when the request names their author, series or community; then genre
 * communities by their name, sub-genre and genre tags; topic communities
 * fill what is left. A quiet community (by the activity check, or by its
 * listed numbers) still serves a request that names it, but otherwise
 * comes after the busy ones. Private, banned and vanished ones are
 * skipped.
 */
export function chooseCommunities(
  communities: Community[],
  statuses: Map<string, CommunityStatus["state"]>,
  request: { text: string; named: string | null; genres: string[] },
): CommunityChoice {
  const text = ALIASES.reduce(
    (words, [pattern, alias]) =>
      pattern.test(words) ? `${words} ${alias}` : words,
    normalizeText(
      [request.text, request.named ?? "", ...request.genres].join(" "),
    ),
  )
  const count = (phrases: string[]) =>
    phrases.filter((phrase) => mentions(text, phrase)).length
  /** A longer phrase is a more specific match ("progression fantasy"). */
  const weigh = (phrases: string[]) =>
    phrases
      .filter((phrase) => mentions(text, phrase))
      .reduce((sum, phrase) => sum + normalizeText(phrase).split(" ").length, 0)
  const busier = (a: Community, b: Community) =>
    (b.weeklyContributions ?? 0) - (a.weeklyContributions ?? 0)
  const usable = communities.flatMap((community) => {
    const state = statuses.get(community.name.toLowerCase())
    if (state === "private" || state === "missing") return []
    const quiet =
      state === "quiet" ||
      (state === undefined &&
        isQuiet(community.weeklyContributions, community.weeklyVisitors))
    return [{ community, quiet }]
  })
  const matched = usable
    .flatMap(({ community, quiet }) => {
      const { kind, name } = community
      if (kind === "general") return []
      if (kind === "author" || kind === "series") {
        const people = count([name, ...community.authors, ...community.series])
        return people ? [{ community, quiet, people, tags: 0 }] : []
      }
      // Without a name or sub-genre match, genres alone match only a
      // community wholly about the asked ones: historical fiction, not
      // historical romance.
      const genres = community.genres.length
      const tags =
        10 * weigh([name, ...community.subgenres]) ||
        (genres && count(community.genres) === genres ? 1 : 0)
      return tags ? [{ community, quiet, people: 0, tags }] : []
    })
    .sort(
      (a, b) =>
        b.people - a.people ||
        Number(a.quiet) - Number(b.quiet) ||
        b.tags - a.tags ||
        busier(a.community, b.community),
    )
    .map(({ community }) => community)
  const niche = matched
    .filter((community) => community.kind !== "topic")
    .slice(0, MAX_NICHE)
  const topics = matched
    .filter((community) => community.kind === "topic")
    .slice(0, MAX_NICHE - niche.length)
  const general = usable
    .filter(({ community, quiet }) => community.kind === "general" && !quiet)
    .map(({ community }) => community)
    .sort(busier)
    .slice(0, MAX_GENERAL)
  const covered = usable.flatMap(({ community }) => [
    ...community.genres,
    ...community.subgenres,
  ])
  return {
    niche: niche.map((community) => community.name),
    topics: topics.map((community) => community.name),
    general: general.length
      ? general.map((community) => community.name)
      : FALLBACK_GENERAL,
    uncovered: request.genres.filter((genre) => {
      const asked = normalizeText(genre)
      return !covered.some(
        (tag) => mentions(asked, tag) || mentions(normalizeText(tag), genre),
      )
    }),
  }
}

/**
 * Busy reading communities Reddit finds for a genre no listed community
 * covers, cached for 30 days: those whose description is about books (not
 * nonfiction) and names the genre, checked to have at least 100
 * contributions a week.
 */
export async function discoverCommunities(
  apiKey: string,
  genre: string,
): Promise<{ names: string[]; credits: number }> {
  let credits = 0
  const names = await cachedList(
    normalizeText(genre),
    "reddit-discover:",
    cacheTtl.communities,
    async () => {
      const found = await searchCommunities(apiKey, `${genre} books`)
      credits += found.credits
      const words = normalizeText(genre)
        .split(" ")
        .filter((word) => word.length > 2)
      const candidates = found.communities
        .filter(
          (community) =>
            !community.nsfw &&
            READING.test(community.description) &&
            !NONFICTION.test(community.description) &&
            words.some((word) =>
              normalizeText(
                `${community.name} ${community.title} ${community.description}`,
              ).includes(word),
            ),
        )
        .slice(0, MAX_NICHE)
      const details = await Promise.all(
        candidates.map((community) => communityDetails(apiKey, community.name)),
      )
      return details.flatMap((each) => {
        if (each.state !== "found") return []
        credits += 1
        return !each.nsfw &&
          (each.weeklyContributions ?? 0) >= DISCOVERED_CONTRIBUTIONS
          ? [each.name]
          : []
      })
    },
  )
  return { names, credits }
}

export type CommunityStatus = {
  state: "active" | "quiet" | "private" | "missing"
  weeklyContributions: number | null
  weeklyVisitors: number | null
  checkedAt: string
}

/**
 * What the latest activity check found for each listed community it has
 * checked, by lower-case name.
 */
export async function communityStatuses(): Promise<
  Map<string, CommunityStatus["state"]>
> {
  const { found } = await readCached<CommunityStatus>(
    communityDirectory().map((community) => community.name.toLowerCase()),
    STATUS,
    // The latest check counts until the next one replaces it.
    Number.MAX_SAFE_INTEGER,
  )
  return new Map([...found].map(([name, status]) => [name, status.state]))
}

/**
 * The monthly activity check: each listed community not checked in 30
 * days, a few per scheduler tick. Returns the credits spent. A check that
 * failed is tried again next tick.
 */
export async function refreshCommunities(
  apiKey: string,
  limit = CHECKS_PER_TICK,
): Promise<number> {
  const listed = new Map(
    communityDirectory().map((community) => [
      community.name.toLowerCase(),
      community.name,
    ]),
  )
  const { missing } = await readCached<CommunityStatus>(
    [...listed.keys()],
    STATUS,
    cacheTtl.communities,
  )
  const due = missing.slice(0, limit)
  const checks = await Promise.allSettled(
    due.map((key) => communityDetails(apiKey, listed.get(key) ?? key)),
  )
  const checkedAt = new Date().toISOString()
  const statuses = new Map<string, CommunityStatus>()
  let credits = 0
  for (const [index, check] of checks.entries()) {
    const name = due[index]
    if (!name || check.status === "rejected") continue
    const details = check.value
    if (details.state !== "found") {
      statuses.set(name, {
        state: details.state,
        weeklyContributions: null,
        weeklyVisitors: null,
        checkedAt,
      })
      continue
    }
    credits += 1
    statuses.set(name, {
      state: isQuiet(details.weeklyContributions, details.weeklyVisitors)
        ? "quiet"
        : "active",
      weeklyContributions: details.weeklyContributions,
      weeklyVisitors: details.weeklyVisitors,
      checkedAt,
    })
  }
  await storeCached([...statuses.keys()], STATUS, statuses)
  return credits
}
