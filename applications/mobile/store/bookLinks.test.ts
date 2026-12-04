import assert from "node:assert/strict"
import { test } from "vitest"

import { buildBookLinks } from "./bookLinks"

test("Goodreads opens a Goodreads ID, else searches; an imported ISBN can name another edition", () => {
  const book = {
    title: "Semiosis",
    authors: ["Sue Burke"],
    ids: { isbn13: "978-0-7653-9152-3" },
  }
  assert.equal(
    buildBookLinks({
      ...book,
      identifierGroups: [
        [{ kind: null, name: "Goodreads", value: "35018907" }],
      ],
    })[0]?.url,
    "https://www.goodreads.com/book/show/35018907",
  )
  assert.equal(
    buildBookLinks(book)[0]?.url,
    "https://www.goodreads.com/search?q=Semiosis%20Sue%20Burke",
  )
})

test("searches encode the title and primary author without losing punctuation", () => {
  const urls = buildBookLinks({
    title: "Café & Co.: #1",
    authors: ["Zoë Martín", "Another Author"],
  }).map(({ url }) => url)
  const query = "Caf%C3%A9%20%26%20Co.%3A%20%231%20Zo%C3%AB%20Mart%C3%ADn"
  assert.deepEqual(urls, [
    `https://www.goodreads.com/search?q=${query}`,
    `https://app.thestorygraph.com/browse?search_term=${query}`,
    `https://en.wikipedia.org/w/index.php?search=${query}`,
  ])
})

test("missing authors leave a title-only search and no title means no search", () => {
  assert.equal(
    buildBookLinks({ title: "Semiosis", authors: [] })[0]?.url,
    "https://www.goodreads.com/search?q=Semiosis",
  )
  assert.deepEqual(buildBookLinks({ title: " ", authors: ["Sue Burke"] }), [])
})

test("Audible uses an ASIN, preferring the Audible identifier from any format", () => {
  const book = { title: "Semiosis", authors: [] }
  assert.equal(
    buildBookLinks({
      ...book,
      ids: { isbn13: "9780765391523", asin: " " },
    }).find(({ label }) => label === "Audible"),
    undefined,
  )
  assert.equal(
    buildBookLinks({ ...book, ids: { asin: "B002UZI17C" } }).find(
      ({ label }) => label === "Audible",
    )?.url,
    "https://www.audible.com/pd/B002UZI17C",
  )
  const links = buildBookLinks({
    ...book,
    identifierGroups: [
      [{ kind: "asin", name: "ASIN", value: "B002UZI17C" }],
      undefined,
      [{ kind: "audible", name: "Audible ASIN", value: " B00J34ZKNG " }],
    ],
  })
  assert.equal(
    links.find(({ label }) => label === "Audible")?.url,
    "https://www.audible.com/pd/B00J34ZKNG",
  )
})

test("Hardcover uses the book slug, not a book or edition ID", () => {
  const book = { title: "Semiosis", authors: [] }
  const bookIds = [
    { kind: "hardcover-book-id", name: "Hardcover Book ID", value: "12345" },
    {
      kind: "hardcover-edition-id",
      name: "Hardcover Edition ID",
      value: "9876",
    },
  ]
  assert.equal(
    buildBookLinks({ ...book, identifierGroups: [bookIds] }).find(
      ({ label }) => label === "Hardcover",
    ),
    undefined,
  )
  assert.equal(
    buildBookLinks({
      ...book,
      identifierGroups: [
        bookIds,
        [
          {
            kind: "hardcover-book-slug",
            name: "Hardcover Book Slug",
            value: "semiosis",
          },
        ],
      ],
    }).find(({ label }) => label === "Hardcover")?.url,
    "https://hardcover.app/books/semiosis",
  )
})
