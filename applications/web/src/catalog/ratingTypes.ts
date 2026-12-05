// Kept free of server imports: the app reads these types too.

/** Fewer ratings than this are too few to show; the rating is then null. */
export const MIN_RATING_COUNT = 25

/** Listener ratings from Audible for one edition of a book. */
export type BookRating = {
  /** Average of every rating, 1 to 5. */
  average: number
  /** How many listeners rated it; at least `MIN_RATING_COUNT`. */
  count: number
  /** How many of them wrote a review. */
  reviews: number
  /** The Audible edition the numbers belong to. */
  asin: string
}
