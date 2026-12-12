import { type Href } from "expo-router"
import { useMemo } from "react"

import { seriesAnnouncementLabel } from "@/components/seriesLabel"
import { type BookWithRelations } from "@/database/books"
import { useListBooksQuery } from "@/store/localApi"
import { requestDetailHref } from "@/store/requestNavigation"
import { catalogBookPickerHref } from "@/store/seriesRequests"
import {
  getFeaturedSeries,
  nextCatalogBookAfterFinish,
  nextInSeriesAfter,
  seriesPosition,
} from "@/store/seriesProgress"
import { type UUID } from "@/uuid"

import { useRequestsEnabled } from "./useBookRequests"
import { useCatalogBookRequest } from "./useCatalogBookRequest"
import { useSeriesProgress } from "./useSeriesProgress"
import { useShortlist } from "./useShortlist"

type NextAfterFinish =
  | { book: BookWithRelations; label: string }
  | { href: Href; action: "get" | "view request for"; label: string }

const EMPTY_BOOKS: BookWithRelations[] = []

/**
 * The book to offer after finishing `bookUuid`: the next book in its series,
 * otherwise the top of the Shortlist.
 */
export function useNextAfterFinish(bookUuid: UUID, enabled: boolean) {
  const { data: books = EMPTY_BOOKS } = useListBooksQuery()
  const { bookUuids: shortlist } = useShortlist()
  const progress = useSeriesProgress(books, enabled)
  const { book, membership, catalog, upcoming } = useMemo(() => {
    if (!enabled) return {}
    const book = books.find((entry) => entry.uuid === bookUuid)
    const membership = book && getFeaturedSeries(book)
    const catalog = progress.find(
      (series) =>
        series.uuid === membership?.uuid &&
        series.books[0]?.serverUuid === book?.serverUuid,
    )?.catalog
    // The book after this one, even when a later book is already started.
    const upcoming =
      book && membership && catalog
        ? nextCatalogBookAfterFinish(
            catalog.mainRows,
            seriesPosition(book, membership.uuid, catalog.summary),
          )
        : undefined
    return { book, membership, catalog, upcoming }
  }, [books, bookUuid, enabled, progress])
  const getEntry = enabled && !upcoming?.book ? upcoming?.entry : undefined
  const serverUuid = getEntry ? book?.serverUuid : undefined
  const requestsEnabled = useRequestsEnabled(serverUuid)
  const request = useCatalogBookRequest(serverUuid, getEntry, requestsEnabled)

  return useMemo<{
    next: NextAfterFinish | null
    announced: string | null
  }>(() => {
    if (!enabled) return { next: null, announced: null }
    const announcement = seriesAnnouncementLabel(catalog?.announced?.entry)
    const announced = announcement ? `Next: ${announcement}` : null
    if (catalog && upcoming) {
      const label = `#${upcoming.entry.position} ${upcoming.book?.title ?? upcoming.entry.work.title}`
      if (upcoming.book)
        return { next: { book: upcoming.book, label }, announced }
      if (serverUuid && request) {
        return {
          next: {
            href: requestDetailHref(serverUuid, request.uuid),
            action: "view request for",
            label,
          },
          announced,
        }
      }
      return {
        next:
          serverUuid && requestsEnabled
            ? {
                href: catalogBookPickerHref(
                  serverUuid,
                  catalog.summary.uuid,
                  upcoming.entry,
                ),
                action: "get",
                label,
              }
            : null,
        announced,
      }
    }
    if (!catalog) {
      const inSeries = nextInSeriesAfter(books, bookUuid)
      if (inSeries) {
        const position = inSeries.series.find(
          ({ uuid }) => uuid === membership?.uuid,
        )?.position
        const label =
          membership?.name && position != null
            ? `${membership.name} #${position}`
            : inSeries.title
        return { next: { book: inSeries, label }, announced }
      }
    }

    const top = shortlist
      .filter((uuid) => uuid !== bookUuid)
      .map((uuid) => books.find((book) => book.uuid === uuid))
      .find((book) => book && book.status?.name !== "Read")
    const next: NextAfterFinish | null = top
      ? { book: top, label: top.title }
      : null
    return { next, announced }
  }, [
    enabled,
    books,
    bookUuid,
    membership,
    catalog,
    upcoming,
    serverUuid,
    request,
    requestsEnabled,
    shortlist,
  ])
}
