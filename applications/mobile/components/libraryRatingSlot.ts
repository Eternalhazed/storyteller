import { type BookWithRelations } from "@/database/books"

export function getLibraryRatingSlot(
  book: Pick<BookWithRelations, "userBookRating" | "listenerRating"> & {
    status?: { name: string } | null
  },
  canRate = false,
) {
  const { listenerRating } = book
  const rating = book.userBookRating?.rating
  if (rating != null)
    return { kind: "personal", rating, listenerRating } as const
  if (canRate && book.status?.name === "Read") {
    return { kind: "prompt", listenerRating } as const
  }
  if (listenerRating) return { kind: "audible", listenerRating } as const
  return null
}

const personalRatingFormat = new Intl.NumberFormat(undefined, {
  maximumFractionDigits: 2,
})

export function formatPersonalRating(rating: number) {
  return personalRatingFormat.format(rating)
}
