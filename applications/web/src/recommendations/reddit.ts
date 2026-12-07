import { z } from "zod"

import { cacheTtl, cachedList, cachedMany } from "@/catalog/cache"
import { normalizeText } from "@/catalog/normalize"

/**
 * Book communities where readers answer specific requests ("series like
 * Sharpe"). The librarian may add one more per search.
 */
export const DEFAULT_SUBREDDITS = [
  "suggestmeabook",
  "booksuggestions",
  "HistoricalFiction",
  "books",
]
/** A subreddit name as Reddit allows it. */
export const SUBREDDIT_NAME = /^[A-Za-z0-9_]{2,21}$/
/**
 * FetchLayer's pay-as-you-go price of one credit ($1.99 per 1,000), in
 * millionths of a dollar. A search page costs one credit, and so do up to
 * two comment pages of a thread.
 */
export const REDDIT_CREDIT_MICRO_USD = 1990

const API = "https://api.fetchlayer.dev/reddit"
const TIMEOUT_MS = 25_000
/** A thread needs this many comments to be worth reading. */
const MIN_COMMENTS = 3
const TOP_COMMENTS = 6
/** Text per comment the model reads. */
const COMMENT_CHARS = 300
const REQUEST_TITLE =
  /\?|\b(like|similar|recommend\w*|suggest\w*|looking for|need|any)\b/i

export type RedditPost = {
  id: string
  url: string
  subreddit: string
  title: string
  score: number
  comments: number
}
export type RedditComment = { score: number; text: string }
export type RedditThread = RedditPost & { top: RedditComment[] }

const SearchSchema = z.object({
  pagesScraped: z.number().nullish(),
  items: z.array(
    z.object({
      id: z.string().nullish(),
      subreddit: z.string().nullish(),
      title: z.string().nullish(),
      permalink: z.string().nullish(),
      score: z.number().nullish(),
      commentCount: z.number().nullish(),
      nsfw: z.boolean().nullish(),
      removed: z.boolean().nullish(),
    }),
  ),
})

const PostSchema = z.object({
  commentPagesScraped: z.number().nullish(),
  comments: z.array(
    z.object({
      author: z.string().nullish(),
      score: z.number().nullish(),
      bodyText: z.string().nullish(),
      stickied: z.boolean().nullish(),
      distinguished: z.string().nullish(),
      removed: z.boolean().nullish(),
    }),
  ),
})

async function call(
  apiKey: string,
  endpoint: "search" | "post",
  body: Record<string, unknown>,
): Promise<unknown> {
  const response = await fetch(`${API}/${endpoint}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    // Matching our own timeout lets FetchLayer answer before we give up.
    body: JSON.stringify({ ...body, timeoutMs: TIMEOUT_MS }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined)
    throw new Error(`Reddit ${endpoint} returned HTTP ${response.status}`)
  }
  return response.json()
}

/**
 * Posts matching `query` in `subreddits`, cached for a week. `credits` is
 * what this call cost: none when it came from the cache.
 */
export async function searchThreads(
  apiKey: string,
  query: string,
  subreddits: string[],
): Promise<{ posts: RedditPost[]; credits: number }> {
  const communities = [...subreddits].sort((a, b) =>
    a.toLowerCase().localeCompare(b.toLowerCase()),
  )
  let credits = 0
  const posts = await cachedList(
    `${communities.join("+").toLowerCase()}:${normalizeText(query)}`,
    "reddit-search:",
    cacheTtl.reddit,
    async () => {
      // Reddit's own search operators reach several communities in one page.
      const filter = communities.map((name) => `subreddit:${name}`).join(" OR ")
      const { pagesScraped, items } = SearchSchema.parse(
        await call(apiKey, "search", {
          query: `${query} (${filter})`,
          sort: "relevance",
          time: "all",
          limit: 25,
          pages: 1,
        }),
      )
      credits = Math.max(1, pagesScraped ?? 1)
      return items.flatMap((item): RedditPost[] =>
        item.id &&
        item.permalink &&
        item.title &&
        item.subreddit &&
        !item.nsfw &&
        !item.removed
          ? [
              {
                id: item.id,
                url: item.permalink,
                subreddit: item.subreddit,
                title: item.title,
                score: item.score ?? 0,
                comments: item.commentCount ?? 0,
              },
            ]
          : [],
      )
    },
  )
  return { posts, credits }
}

/**
 * The threads worth reading, best first: questions readers answered at
 * length, with many comments and a high score.
 */
export function bestThreads(posts: RedditPost[]): RedditPost[] {
  const weight = (post: RedditPost) =>
    2 * Math.log1p(post.comments) +
    Math.log1p(Math.max(post.score, 0)) +
    (REQUEST_TITLE.test(post.title) ? 1 : 0)
  return posts
    .filter((post) => post.comments >= MIN_COMMENTS)
    .sort((a, b) => weight(b) - weight(a))
}

/** A thread's top answers, cached for a week; `credits` as for a search. */
export async function readThread(
  apiKey: string,
  post: RedditPost,
): Promise<{ thread: RedditThread; credits: number }> {
  let credits = 0
  const cached = await cachedMany(
    [post.id],
    "reddit-thread:",
    cacheTtl.reddit,
    async () => {
      const { commentPagesScraped, comments } = PostSchema.parse(
        await call(apiKey, "post", {
          url: post.url,
          sort: "top",
          depth: 0,
          commentLimit: TOP_COMMENTS + 4,
          pages: 1,
        }),
      )
      credits = Math.max(1, Math.ceil((commentPagesScraped ?? 1) / 2))
      const top = comments
        .filter(
          (comment) =>
            !comment.removed &&
            !comment.stickied &&
            comment.distinguished !== "moderator" &&
            comment.author !== "AutoModerator" &&
            (comment.score ?? 0) > 0,
        )
        .map((comment) => ({
          score: comment.score ?? 0,
          text: (comment.bodyText ?? "").replace(/\s+/g, " ").trim(),
        }))
        .filter(
          ({ text }) => text && text !== "[deleted]" && text !== "[removed]",
        )
        .sort((a, b) => b.score - a.score)
        .slice(0, TOP_COMMENTS)
        .map(({ score, text }) => ({
          score,
          text:
            text.length <= COMMENT_CHARS
              ? text
              : `${text.slice(0, COMMENT_CHARS - 1)}…`,
        }))
      return new Map([[post.id, top]])
    },
  )
  return { thread: { ...post, top: cached.get(post.id) ?? [] }, credits }
}
