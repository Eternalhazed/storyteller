type BookIdentifier = {
  kind: string | null
  name: string
  value: string
}

export type BookLinkInput = {
  title: string
  authors: readonly string[]
  ids?: Readonly<Record<string, string>> | undefined
  identifierGroups?: ReadonlyArray<readonly BookIdentifier[] | undefined>
}

type BookLink = {
  label: string
  url: string
  subtitle?: string
}

function asinCode(value: string | undefined) {
  const code = value?.trim().toUpperCase()
  return code && /^[A-Z0-9]{10}$/.test(code) ? code : undefined
}

function goodreadsId(value: string | undefined) {
  const id = value?.trim()
  return id && /^\d+$/.test(id) ? id : undefined
}

function hardcoverSlug(value: string | undefined) {
  const slug = value?.trim()
  return slug && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(slug)
    ? slug
    : undefined
}

export function buildBookLinks({
  title,
  authors,
  ids,
  identifierGroups = [],
}: BookLinkInput): BookLink[] {
  let goodreads = goodreadsId(ids?.["goodreads"])
  let audible = asinCode(ids?.["audible"])
  let asin = asinCode(ids?.["asin"])
  let hardcover = hardcoverSlug(ids?.["hardcover-book-slug"])
  for (const identifiers of identifierGroups) {
    if (!identifiers) continue
    for (const { kind, name, value } of identifiers) {
      switch (kind) {
        case "audible":
          audible ??= asinCode(value)
          break
        case "asin":
          asin ??= asinCode(value)
          break
        case "hardcover-book-slug":
          hardcover ??= hardcoverSlug(value)
          break
        default:
          if (name.toLowerCase() === "goodreads")
            goodreads ??= goodreadsId(value)
      }
    }
  }

  const bookTitle = title.trim()
  const author = authors.find((name) => /\S/.test(name))?.trim()
  const query = bookTitle
    ? encodeURIComponent(author ? `${bookTitle} ${author}` : bookTitle)
    : ""
  const links: BookLink[] = []
  // Not by ISBN: an imported ISBN can belong to another edition (a comic
  // adaptation, say), while a search by title and author finds the book.
  const reviews = goodreads
    ? `https://www.goodreads.com/book/show/${goodreads}`
    : query && `https://www.goodreads.com/search?q=${query}`
  if (reviews)
    links.push({
      label: "Goodreads",
      subtitle: "Reviews and ratings",
      url: reviews,
    })
  if (query) {
    links.push(
      {
        label: "The StoryGraph",
        url: `https://app.thestorygraph.com/browse?search_term=${query}`,
      },
      {
        label: "Wikipedia",
        url: `https://en.wikipedia.org/w/index.php?search=${query}`,
      },
    )
  }
  const sample = audible ?? asin
  if (sample)
    links.push({
      label: "Audible",
      subtitle: "Listen to a sample",
      url: `https://www.audible.com/pd/${sample}`,
    })
  if (hardcover)
    links.push({
      label: "Hardcover",
      url: `https://hardcover.app/books/${hardcover}`,
    })
  return links
}
