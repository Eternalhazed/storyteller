import { getCatalog } from "./index"
import {
  mainTitle,
  normalizeText,
  sameWork,
  sameWorkAllowingInitials,
} from "./normalize"
import { type CatalogSeries, type CatalogWork } from "./types"

type WorkName = Pick<CatalogWork, "title" | "authors">
type SeriesBook = WorkName & {
  series: { name: string; key: string | null; position: number | null } | null
}

export function seriesNameMatches(a: string, b: string): boolean {
  const x = normalizeText(a)
  const y = normalizeText(b)
  return !!x && !!y && (x.includes(y) || y.includes(x))
}

export function matchesSeriesWork(a: WorkName, b: WorkName): boolean {
  if (!a.authors.length || !b.authors.length) {
    const title = mainTitle(a.title)
    return !!title && title === mainTitle(b.title)
  }
  return sameWork(a, b) || sameWorkAllowingInitials(a, b)
}

/** Look up the named listing, giving the reader's own editions priority. */
export async function findCatalogSeries(
  name: string,
  author: string | null,
  books: readonly SeriesBook[],
): Promise<CatalogSeries | null> {
  const catalog = getCatalog()
  const normalizedName = normalizeText(name)
  const [byTitle, byAuthor] = await Promise.all([
    catalog.search({ title: name, author, limit: 10 }),
    author ? catalog.worksByAuthor(author, 50) : Promise.resolve([]),
  ])
  const known = books.filter(
    (book) => book.series && seriesNameMatches(book.series.name, name),
  )
  const preferred = new Set(known.flatMap((book) => book.series?.key ?? []))
  const hits = [...byTitle, ...byAuthor]
  const named = (refs: CatalogWork["series"]) => [
    ...refs.filter((ref) => normalizeText(ref.name) === normalizedName),
    ...refs.filter((ref) => seriesNameMatches(ref.name, name)),
  ]
  const keys = new Set([
    ...preferred,
    ...named(hits.flatMap((work) => work.series)).map((ref) => ref.key),
  ])
  // Ebook-only matches may not carry series metadata.
  if (!keys.size) {
    const resolved = await Promise.all(
      hits
        .filter((work) => !work.series.length)
        .slice(0, 3)
        .map(({ title, authors }) => catalog.resolve({ title, authors })),
    )
    for (const ref of named(
      resolved.flatMap((each) => each?.work.series ?? []),
    )) {
      keys.add(ref.key)
    }
  }
  if (!keys.size) return null

  const requested = [...keys].slice(0, 6)
  const listings = await catalog.getSeries(requested)
  let best: CatalogSeries | null = null
  let bestMatches = -1
  for (const key of requested) {
    const listing = listings.get(key)
    if (!listing?.books.length) continue
    if (preferred.has(key)) return listing
    const matches = known.filter((book) =>
      listing.books.some(({ work }) => matchesSeriesWork(work, book)),
    ).length
    if (matches <= bestMatches) continue
    best = listing
    bestMatches = matches
  }
  return best
}
