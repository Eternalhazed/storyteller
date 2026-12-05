import { expect, test } from "vitest"

import { getLibraryRatingSlot } from "./libraryRatingSlot"

const listenerRating = {
  average: 4.6,
  count: 20_000,
  reviews: 500,
  asin: "EXAMPLE",
}
const unrated = { userBookRating: null, listenerRating }
const read = { name: "Read" }

test("unread books only show the listener rating", () => {
  expect(
    getLibraryRatingSlot({ ...unrated, status: { name: "Reading" } }, true),
  ).toEqual({ kind: "audible", listenerRating })
})

test("finished books prompt for a rating in details but not in search", () => {
  const book = { ...unrated, status: read }
  expect(getLibraryRatingSlot(book, true)).toEqual({
    kind: "prompt",
    listenerRating,
  })
  expect(getLibraryRatingSlot(book)).toEqual({
    kind: "audible",
    listenerRating,
  })
  expect(getLibraryRatingSlot({ ...book, listenerRating: null }, true)).toEqual(
    {
      kind: "prompt",
      listenerRating: null,
    },
  )
})

test.each([0, 4, 4.5])(
  "prefers a personal rating of %s regardless of status",
  (rating) => {
    const book = {
      listenerRating,
      userBookRating: { rating, review: null },
      status: { name: "To read" },
    }
    expect(getLibraryRatingSlot(book, true)).toEqual({
      kind: "personal",
      rating,
      listenerRating,
    })
    expect(getLibraryRatingSlot(book)).toEqual({
      kind: "personal",
      rating,
      listenerRating,
    })
  },
)

test("a review without stars is not a rating", () => {
  expect(
    getLibraryRatingSlot(
      {
        listenerRating: null,
        userBookRating: { rating: null, review: "A note without a score" },
      },
      true,
    ),
  ).toBeNull()
})
