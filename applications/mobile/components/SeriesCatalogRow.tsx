import { type SeriesSummaryBook } from "@storyteller/web/src/catalog/seriesSummaryTypes"
import { type Href, Link } from "expo-router"
import { type ReactNode } from "react"
import { Pressable, View } from "react-native"

import { type BookWithRelations } from "@/database/books"
import { cn } from "@/lib/utils"
import { requestDetailHref } from "@/store/requestNavigation"
import { catalogBookPickerHref } from "@/store/seriesRequests"
import { type UUID } from "@/uuid"

import { BookThumbnailImage } from "./BookThumbnail"
import { RecommendationCover } from "./RecommendationCards"
import { formatSeriesReleaseDate, seriesNextLabel } from "./seriesLabel"
import { Button } from "./ui/button"
import { Text } from "./ui/text"

export type SeriesPageBook = {
  position: number | null
  book: BookWithRelations | undefined
  entry: SeriesSummaryBook | undefined
  released?: boolean
  prequel?: boolean
  requestUuid?: UUID | null | undefined
}

export function SeriesCatalogRow({
  item: { position, book, entry, released, requestUuid, prequel },
  seriesUuid,
  serverUuid,
  requestsEnabled,
  requestStatus,
  bookAction,
  next,
  featured = false,
}: {
  item: SeriesPageBook
  seriesUuid: UUID
  serverUuid: UUID | undefined
  requestsEnabled: boolean
  requestStatus?: string | undefined
  bookAction?: ReactNode
  next: boolean
  featured?: boolean
}) {
  // The reader's own copy keeps its own title; the catalog names the others.
  const title = book?.title ?? entry?.work.title
  const progression = book?.position?.locator.locations?.totalProgression ?? 0
  const reading = book?.status?.name === "Reading" || progression > 0

  let state: string | undefined
  let href: Href | undefined
  let getHref: Href | undefined
  if (book) {
    href = { pathname: "/book/[uuid]", params: { uuid: book.uuid } }
    state =
      book.status?.name === "Read"
        ? "Read"
        : reading
          ? `Reading ${Math.round(Math.max(0, Math.min(1, progression)) * 100)}%`
          : "Not started"
  } else if (requestUuid && serverUuid) {
    href = requestDetailHref(serverUuid, requestUuid)
    state = requestStatus ?? "Requested"
  } else if (entry && !released && entry.releaseDate) {
    state = `Out ${formatSeriesReleaseDate(entry.releaseDate)}`
  } else if (entry && released && serverUuid && requestsEnabled) {
    state = "Not in your library"
    getHref = catalogBookPickerHref(serverUuid, seriesUuid, entry)
  } else {
    state = "Not in your library"
  }

  const number =
    position === null
      ? "Unnumbered"
      : `#${position}${prequel ? " · Prequel" : ""}`
  const content = (
    <>
      {book ? (
        <BookThumbnailImage
          book={book}
          width={64}
          height={96}
          showActions={false}
        />
      ) : (
        <RecommendationCover url={entry?.coverUrl ?? null} />
      )}
      <View className="min-w-0 flex-1 gap-1">
        <Text
          className={cn(
            "text-sm",
            next ? "text-primary font-semibold" : "text-muted-foreground",
          )}
        >
          {featured
            ? entry
              ? seriesNextLabel(entry, title)
              : "Next in series"
            : number}
        </Text>
        {(!featured || !entry) && (
          <Text className="font-semibold">{title}</Text>
        )}
        {state && (
          <Text className="text-muted-foreground text-sm">{state}</Text>
        )}
        {getHref && (
          <Link href={getHref} asChild>
            <Button
              variant="outline"
              size="sm"
              className="self-start"
              accessibilityLabel={`Get ${title}`}
            >
              <Text>Get</Text>
            </Button>
          </Link>
        )}
      </View>
    </>
  )
  return (
    <View
      className={cn(
        "border-border overflow-hidden rounded-lg border",
        next && "border-primary bg-primary/5",
      )}
    >
      {href ? (
        <Link href={href} asChild>
          <Pressable
            className="flex-row gap-4 p-4 active:opacity-70"
            accessibilityRole="link"
          >
            {content}
          </Pressable>
        </Link>
      ) : (
        <View className="flex-row gap-4 p-4">{content}</View>
      )}
      {bookAction && <View className="px-4 pb-4">{bookAction}</View>}
    </View>
  )
}
