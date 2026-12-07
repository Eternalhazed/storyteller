import { randomUUID } from "node:crypto"

import { type ModelClient } from "@storyteller/xray"

import { type TestDbContext } from "@/__tests__/harness/testDb"
import { mainTitle, normalizeText, sameWork } from "@/catalog/normalize"
import {
  type Catalog,
  type CatalogSeries,
  type CatalogWork,
} from "@/catalog/types"
import { type UUID } from "@/uuid"

/** Made-up catalog entries shaped like the real ones. */
export function work(
  key: string,
  title: string,
  author: string,
  extra: Partial<CatalogWork> = {},
): CatalogWork {
  return {
    key,
    title,
    subtitle: null,
    authors: [author],
    narrators: ["A. Narrator"],
    series: [],
    releaseDate: "2010-01-01",
    language: "en",
    runtimeMinutes: 600,
    pages: null,
    abridged: false,
    subjects: ["Fiction"],
    description: `${title}, a novel.`,
    coverUrl: null,
    rating: null,
    ids: { asin: key.split(":")[1] ?? key },
    ...extra,
  }
}

function seriesOf(
  key: string,
  name: string,
  author: string,
  titles: string[],
  subjects: string[],
  releases: string[] = [],
): { series: CatalogSeries; works: CatalogWork[] } {
  const works = titles.map((title, index) =>
    work(`audible:${key}${index + 1}`, title, author, {
      series: [{ key: `audible:${key}`, name, position: index + 1 }],
      releaseDate: releases[index] ?? `20${String(index + 10)}-01-01`,
      subjects,
    }),
  )
  return {
    works,
    series: {
      key: `audible:${key}`,
      name,
      authors: [author],
      books: works.map((each, index) => ({ position: index + 1, work: each })),
      latestReleaseDate: works.at(-1)?.releaseDate ?? null,
    },
  }
}

export function fakeUniverse() {
  const naval = ["Historical Fiction", "Naval"]
  const aubrey = seriesOf(
    "AM",
    "Aubrey/Maturin",
    "Patrick O'Brian",
    [
      "Master and Commander",
      "Post Captain",
      "HMS Surprise",
      "The Mauritius Command",
    ],
    naval,
  )
  const frontlines = seriesOf(
    "FL",
    "Frontlines",
    "Marko Kloos",
    ["Terms of Enlistment", "Lines of Departure", "Angles of Attack"],
    ["Military Science Fiction"],
  )
  const emperor = seriesOf(
    "EM",
    "Emperor",
    "Conn Iggulden",
    [
      "The Gates of Rome",
      "The Death of Kings",
      "The Field of Swords",
      "The Gods of War",
      "The Blood of Gods",
    ],
    ["Historical Fiction", "Rome"],
  )
  const palladium = seriesOf(
    "PW",
    "The Palladium Wars",
    "Marko Kloos",
    ["Aftershocks", "Ballistic", "Citadel", "Point of Impact"],
    ["Military Science Fiction"],
  )
  const trilogy = seriesOf(
    "ST",
    "The Short Watch",
    "Jane Harbor",
    ["First Watch", "Middle Watch", "Last Watch"],
    ["Naval"],
  )
  const longRun = seriesOf(
    "LR",
    "Long Run",
    "Sam Fleet",
    Array.from({ length: 12 }, (_, index) => `Long Run ${index + 1}`),
    ["Naval"],
  )
  const standalones = [
    work("audible:KM1", "Killer of Men", "Christian Cameron", {
      subjects: ["Historical Fiction", "Greece"],
    }),
    work("audible:SE1", "Sharpe's Eagle", "Bernard Cornwell", {
      subjects: ["Historical Fiction", "Napoleonic"],
    }),
    work("audible:GE1", "Gardening Basics", "Pat Green", {
      subjects: ["Gardening"],
    }),
    work("audible:FR1", "Le Livre", "Jean Auteur", { language: "fr" }),
    work("audible:FU1", "Future Book", "Pat Later", {
      releaseDate: "2999-01-01",
    }),
    work("audible:HB1", "The Hobbit", "J. R. R. Tolkien", {
      subjects: ["Fantasy"],
    }),
    work("audible:HB2", "The Hobbit", "Someone Else", {
      subjects: ["Children"],
    }),
    // A second edition of a book above, titled with its series in front.
    work("audible:KM2", "The Long War: Killer of Men", "Christian Cameron", {
      subjects: ["Historical Fiction", "Greece"],
    }),
  ]
  const series = [aubrey, frontlines, emperor, palladium, trilogy, longRun]
  const works = [...series.flatMap((each) => each.works), ...standalones]
  return {
    works,
    series: series.map((each) => each.series),
    aubrey,
    frontlines,
    emperor,
    palladium,
    trilogy,
  }
}

/** A catalog held in memory. Records every lookup. */
export class FakeCatalog implements Catalog {
  readonly works: Map<string, CatalogWork>
  readonly series: Map<string, CatalogSeries>
  similarTo = new Map<string, string[]>()
  lookups = 0

  constructor(universe = fakeUniverse()) {
    this.works = new Map(universe.works.map((each) => [each.key, each]))
    this.series = new Map(universe.series.map((each) => [each.key, each]))
  }

  search(query: { title: string; author?: string | null; limit?: number }) {
    this.lookups++
    const wanted = mainTitle(query.title)
    const series = normalizeText(query.title)
    return Promise.resolve(
      [...this.works.values()]
        .filter(
          (each) =>
            (mainTitle(each.title).includes(wanted) ||
              each.series.some((ref) =>
                normalizeText(ref.name).includes(series),
              )) &&
            (!query.author ||
              sameWork(each, { title: each.title, authors: [query.author] })),
        )
        .slice(0, query.limit ?? 10),
    )
  }
  getWorks(keys: string[]) {
    this.lookups++
    return Promise.resolve(
      new Map(
        keys.flatMap((key) =>
          this.works.has(key) ? [[key, this.works.get(key)!]] : [],
        ),
      ),
    )
  }
  findByIsbn() {
    return Promise.resolve(new Map<string, CatalogWork>())
  }
  getSeries(keys: string[]) {
    this.lookups++
    return Promise.resolve(
      new Map(
        keys.flatMap((key) =>
          this.series.has(key) ? [[key, this.series.get(key)!]] : [],
        ),
      ),
    )
  }
  worksByAuthor(author: string) {
    this.lookups++
    return Promise.resolve(
      [...this.works.values()].filter((each) =>
        sameWork(each, { title: each.title, authors: [author] }),
      ),
    )
  }
  similar(key: string) {
    this.lookups++
    return Promise.resolve(
      (this.similarTo.get(key) ?? []).flatMap(
        (each) => this.works.get(each) ?? [],
      ),
    )
  }
  resolve(query: { title: string; authors?: string[] }) {
    this.lookups++
    const found = [...this.works.values()].find((each) =>
      sameWork(each, { title: query.title, authors: query.authors ?? [] }),
    )
    return Promise.resolve(
      found ? { work: found, matchedBy: "title" as const } : null,
    )
  }
}

export type ToolCall = { name: string; input: Record<string, unknown> }

/** One request the stand-in model received. */
export type SeenRequest = {
  model: string
  system: string
  /** The tools it was offered. */
  tools: string[]
  /** Every message's text and tool result, in order. */
  text: string
}

type Block =
  | { type: "text"; text: string }
  | { type: "tool_result"; content: string }
  | { type: "tool_use" }
type Params = {
  model: string
  system: { text: string }[]
  tools: { name: string }[]
  tool_choice?: { type: string }
  messages: { role: string; content: string | Block[] }[]
}

const USAGE_PER_CALL = {
  input_tokens: 1000,
  output_tokens: 200,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
}

/** A book as a librarian tool describes it. */
type Described = {
  key?: string
  title?: string
  status?: string
  facts?: string[]
}

/** The books the tools described so far, in order, each once. */
export function describedBooks(text: string): Described[] {
  const out = new Map<string, Described>()
  const blocks = text.matchAll(
    /<data name="(?:check_books|similar_books|author_books)">\n([\s\S]*?)\n<\/data>/g,
  )
  for (const [, json] of blocks) {
    for (const book of JSON.parse(json ?? "[]") as Described[]) {
      if (book.key && !out.has(book.key)) out.set(book.key, book)
    }
  }
  return [...out.values()]
}

export function answer(fields: Record<string, unknown> = {}): ToolCall {
  return {
    name: "answer",
    input: {
      reply: "Here you go.",
      chips: [],
      show: "nothing",
      finished: null,
      picks: [],
      limits: null,
      ...fields,
    },
  }
}

/**
 * A stand-in for the model behind the librarian's tool loop. By default it
 * checks `candidates` (and looks at `authors`' books, and runs `search`
 * when web search is offered and `reddit` when Reddit threads are), then
 * picks every book the tools called available, citing a fact the tools
 * gave. `script` replaces all of that.
 */
export class FakeLibrarian {
  requests: SeenRequest[] = []
  candidates: { title: string; author: string | null }[] = []
  authors: string[] = []
  search: { objective: string; queries: string[] } | null = null
  reddit: {
    query: string
    named: string | null
    genres: string[] | null
    subreddit: string | null
  } | null = null
  stretch = new Set<string>()
  /** Titles picked with a basis that does not exist. */
  citeNothing = new Set<string>()
  /** Cite ids the way the real model sometimes does: "e3: a fact". */
  verboseIds = false
  script: ((step: number, request: SeenRequest) => ToolCall[]) | null = null
  /** Answer with no tool call at all. */
  silent = false
  fail = false
  /** The limits it answers with after picking; null leaves them as carried. */
  limits: Record<string, unknown> | null = null

  get prompts(): string[] {
    return this.requests.map((each) => `${each.system}\n${each.text}`)
  }

  readonly client = {
    messages: { create: (params: Params) => this.create(params) },
  } as unknown as ModelClient

  private create(params: Params) {
    const text = params.messages
      .flatMap(({ content }) =>
        typeof content === "string"
          ? [content]
          : content.flatMap((block) =>
              block.type === "text"
                ? [block.text]
                : block.type === "tool_result"
                  ? [block.content]
                  : [],
            ),
      )
      .join("\n")
    const seen = {
      model: params.model,
      system: params.system.map((block) => block.text).join("\n"),
      tools: params.tools.map((tool) => tool.name),
      text,
    }
    this.requests.push(seen)
    if (this.fail) return Promise.reject(new Error("model down"))
    const step = params.messages.filter(
      (each) => each.role === "assistant",
    ).length
    if (params.tool_choice?.type === "none") {
      // Asked for the answer as structured output, not a tool call.
      return Promise.resolve({
        content: [
          {
            type: "text",
            text: this.silent
              ? "Hello."
              : JSON.stringify(this.pick(seen).input),
          },
        ],
        stop_reason: "end_turn",
        usage: USAGE_PER_CALL,
      })
    }
    const calls = this.silent
      ? []
      : this.script
        ? this.script(step, seen)
        : this.plan(step, seen)
    return Promise.resolve({
      content: calls.length
        ? calls.map((call, index) => ({
            type: "tool_use",
            id: `call-${step}-${index}`,
            name: call.name,
            input: call.input,
          }))
        : [{ type: "text", text: "Hello." }],
      stop_reason: calls.length ? "tool_use" : "end_turn",
      usage: USAGE_PER_CALL,
    })
  }

  private plan(step: number, seen: SeenRequest): ToolCall[] {
    if (step > 0) return [this.pick(seen)]
    const calls: ToolCall[] = []
    if (this.search && seen.tools.includes("web_search")) {
      calls.push({ name: "web_search", input: this.search })
    }
    if (this.reddit && seen.tools.includes("reddit_threads")) {
      calls.push({ name: "reddit_threads", input: this.reddit })
    }
    if (this.candidates.length) {
      calls.push({
        name: "check_books",
        input: {
          books: this.candidates.map((each) => ({
            ...each,
            series: null,
            number: null,
          })),
        },
      })
    }
    for (const author of this.authors) {
      calls.push({ name: "author_books", input: { author } })
    }
    return calls.length ? calls : [this.pick(seen)]
  }

  /** Pick every available book, citing the page or thread that names it if any. */
  private pick(seen: SeenRequest): ToolCall {
    const pages = [
      ...seen.text.matchAll(/<data name="web_search">\n([\s\S]*?)\n<\/data>/g),
    ].flatMap(
      ([, json]) =>
        JSON.parse(json ?? "[]") as { fact: string; excerpt: string }[],
    )
    const threads = [
      ...seen.text.matchAll(
        /<data name="reddit_threads">\n([\s\S]*?)\n<\/data>/g,
      ),
    ].flatMap(([, json]) =>
      (
        JSON.parse(json ?? "[]") as {
          fact: string
          top: { text: string }[]
        }[]
      ).map((thread) => ({
        fact: thread.fact,
        excerpt: thread.top.map((comment) => comment.text).join(" "),
      })),
    )
    const picks = describedBooks(seen.text)
      .filter(
        (book) => book.status === "available" || book.status === "household",
      )
      .map((book) => {
        const title = book.title ?? ""
        const id = this.citeNothing.has(title)
          ? "e999"
          : ([...pages, ...threads].find((page) => page.excerpt.includes(title))
              ?.fact ??
            book.facts?.[0] ??
            "e1")
        return {
          key: book.key,
          reason: `Because of ${title}`,
          why: `Why ${title}.`,
          basis: [this.verboseIds ? `${id}: a fact` : id],
          stretch: this.stretch.has(title),
        }
      })
    return answer({ show: "picks", picks, limits: this.limits })
  }
}

export function seedReader(ctx: TestDbContext, name: string): UUID {
  const id = randomUUID()
  const permission = randomUUID()
  ctx.sqlite
    .prepare(
      `INSERT INTO user_permission (uuid, book_list, book_read) VALUES (?, 1, 1)`,
    )
    .run(permission)
  ctx.sqlite
    .prepare(
      `INSERT INTO "user" (id, user_permission_uuid, email, name) VALUES (?, ?, ?, ?)`,
    )
    .run(id, permission, `${name}@example.com`, name)
  return id
}

export function privateShelf(ctx: TestDbContext, userId: UUID): UUID {
  const shelf = randomUUID()
  ctx.sqlite
    .prepare(`INSERT INTO collection (uuid, name, public) VALUES (?, ?, 0)`)
    .run(shelf, `Shelf ${shelf.slice(0, 4)}`)
  ctx.sqlite
    .prepare(
      `INSERT INTO collection_to_user (user_id, collection_uuid) VALUES (?, ?)`,
    )
    .run(userId, shelf)
  return shelf
}

/** A library book with an author, on a shelf, optionally read and rated by a reader. */
export function seedLibraryBook(
  ctx: TestDbContext,
  options: {
    title: string
    author: string
    shelf: UUID
    series?: { name: string; position: number }
    reader?: UUID
    status?: "Read" | "Reading" | "To read"
    rating?: number
  },
): UUID {
  const book = randomUUID()
  ctx.sqlite
    .prepare(`INSERT INTO book (uuid, title, asset_dir) VALUES (?, ?, ?)`)
    .run(book, options.title, book)
  ctx.sqlite
    .prepare(
      `INSERT OR IGNORE INTO creator (uuid, name, file_as) VALUES (?, ?, ?)`,
    )
    .run(randomUUID(), options.author, options.author)
  const creator = (
    ctx.sqlite
      .prepare(`SELECT uuid FROM creator WHERE name = ?`)
      .get(options.author) as {
      uuid: string
    }
  ).uuid
  ctx.sqlite
    .prepare(
      `INSERT INTO book_to_creator (book_uuid, creator_uuid, role) VALUES (?, ?, 'aut')`,
    )
    .run(book, creator)
  ctx.sqlite
    .prepare(
      `INSERT INTO book_to_collection (book_uuid, collection_uuid) VALUES (?, ?)`,
    )
    .run(book, options.shelf)
  if (options.series) {
    let series = ctx.sqlite
      .prepare(`SELECT uuid FROM series WHERE name = ?`)
      .get(options.series.name) as { uuid: string } | undefined
    if (!series) {
      series = { uuid: randomUUID() }
      ctx.sqlite
        .prepare(`INSERT INTO series (uuid, name) VALUES (?, ?)`)
        .run(series.uuid, options.series.name)
    }
    ctx.sqlite
      .prepare(
        `INSERT INTO book_to_series (series_uuid, book_uuid, position) VALUES (?, ?, ?)`,
      )
      .run(series.uuid, book, options.series.position)
  }
  if (options.reader && options.status) {
    const status = ctx.sqlite
      .prepare(`SELECT uuid FROM status WHERE name = ?`)
      .get(options.status) as { uuid: string }
    ctx.sqlite
      .prepare(
        `INSERT INTO book_to_status (book_uuid, status_uuid, user_id) VALUES (?, ?, ?)`,
      )
      .run(book, status.uuid, options.reader)
  }
  if (options.reader && options.rating != null) {
    ctx.sqlite
      .prepare(
        `INSERT INTO user_book_rating (user_id, book_uuid, rating) VALUES (?, ?, ?)`,
      )
      .run(options.reader, book, options.rating)
  }
  return book
}

export function statusUuid(ctx: TestDbContext, name: string): UUID {
  return (
    ctx.sqlite.prepare(`SELECT uuid FROM status WHERE name = ?`).get(name) as {
      uuid: UUID
    }
  ).uuid
}
