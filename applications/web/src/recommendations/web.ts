import { z } from "zod"

import { authorKey, mainTitle, normalizeText } from "@/catalog/normalize"

import { type ReaderData } from "./reader"

/**
 * Parallel Search mode. `advanced` found the most catalog-verified books
 * recommended for the request in the 2026-11-30 comparison of all four
 * modes, for about a second more than `fast`.
 */
const SEARCH_MODE = "advanced"
/** Published price of one search in that mode, in millionths of a dollar. */
export const SEARCH_COST_MICRO_USD = 5000
const MAX_RESULTS = 10
/** Excerpt text per page the model reads. */
const SOURCE_CHARS = 2000

export type WebSource = { url: string; title: string; text: string }
export type WebSearchRequest = { objective: string; queries: string[] }
export type WebSearch = (
  apiKey: string,
  request: WebSearchRequest,
) => Promise<WebSource[]>

declare global {
  // eslint-disable-next-line no-var
  var recommendationWebSearch: WebSearch | undefined
}

/** Swapped in by tests; the real one calls Parallel Search. */
export function setWebSearchForTests(search: WebSearch | undefined) {
  globalThis.recommendationWebSearch = search
}

const ResultsSchema = z.object({
  results: z.array(
    z.object({
      url: z.string(),
      title: z.string().nullish(),
      excerpts: z.array(z.string()).nullish(),
    }),
  ),
})

const parallelSearch: WebSearch = async (apiKey, request) => {
  const response = await fetch("https://api.parallel.ai/v1/search", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": apiKey },
    body: JSON.stringify({
      mode: SEARCH_MODE,
      objective: request.objective,
      search_queries: request.queries,
      advanced_settings: { max_results: MAX_RESULTS },
    }),
    signal: AbortSignal.timeout(20_000),
  })
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined)
    throw new Error(`Web search returned HTTP ${response.status}`)
  }
  const { results } = ResultsSchema.parse(await response.json())
  return results.map((result) => ({
    url: result.url,
    title: result.title ?? "",
    text: (result.excerpts ?? []).join(" ").slice(0, SOURCE_CHARS),
  }))
}

export function searchWeb(
  apiKey: string,
  request: WebSearchRequest,
): Promise<WebSource[]> {
  return (globalThis.recommendationWebSearch ?? parallelSearch)(apiKey, request)
}

export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "")
  } catch {
    return url
  }
}

/** `phrase` appears in `text` as whole words (both normalized). */
function containsWords(text: string, phrase: string): boolean {
  return ` ${text} `.includes(` ${phrase} `)
}

/**
 * A title or author from the reader's history that a search would send
 * out, when the reader did not name it themselves in `allowed` (their own
 * words this time). Searches carry only what the reader asked.
 */
export function historyLeak(
  search: string,
  data: ReaderData,
  allowed: string,
): string | null {
  const text = normalizeText(search)
  const own = normalizeText(allowed)
  for (const book of data.books) {
    const title = mainTitle(book.title)
    // One short word ("It", "Dune") is too often an ordinary word.
    if (
      (title.includes(" ") || title.length >= 8) &&
      containsWords(text, title) &&
      !containsWords(own, title)
    ) {
      return book.title
    }
    for (const author of book.authors) {
      const name = authorKey(author)
      if (
        name.includes(" ") &&
        containsWords(text, name) &&
        !containsWords(own, name)
      ) {
        return author
      }
    }
  }
  return null
}
