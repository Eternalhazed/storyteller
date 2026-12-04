import { type SeriesCatalogBook } from "@storyteller/web/src/catalog/seriesListing"
import { type Href, Link } from "expo-router"
import { Pressable, View } from "react-native"

import { type BookWithRelations } from "@/database/books"
import { cn } from "@/lib/utils"
import { requestDetailHref, requestPickerHref } from "@/store/requestNavigation"
import { type UUID } from "@/uuid"

import { BookThumbnailImage } from "./BookThumbnail"
import { RecommendationCover } from "./RecommendationCards"
import { SeriesBookAction } from "./SeriesProgressSection"
import { Button } from "./ui/button"
import { Text } from "./ui/text"

export type SeriesPageBook = {
  position: number | null
  book: BookWithRelations | undefined
  entry: SeriesCatalogBook | undefined
}

export function SeriesCatalogRow({
  item: { position, book, entry },
  seriesUuid,
  serverUuid,
  requestsEnabled,
  successorSource,
  next,
  featured = false,
  behind = false,
}: {
  item: SeriesPageBook
  seriesUuid: UUID
  serverUuid: UUID | undefined
  requestsEnabled: boolean
  successorSource: UUID | undefined
  next: boolean
  featured?: boolean
  behind?: boolean
}) {
  // The reader's own copy keeps its own title; the catalog names the others.
  const title = book?.title ?? entry?.work.title
  const bookUuid = entry?.bookUuid ?? book?.uuid
  const requestUuid = entry?.requestUuid
  const progression = book?.position?.locator.locations?.totalProgression ?? 0
  const reading = book?.status?.name === "Reading" || progression > 0

  let state: string | undefined
  let href: Href | undefined
  let getHref: Href | undefined
  if (bookUuid) {
    href = { pathname: "/book/[uuid]", params: { uuid: bookUuid } }
    state = !book
      ? "On your shelf"
      : book.status?.name === "Read"
        ? "Read"
        : reading
          ? `Reading ${Math.round(Math.max(0, Math.min(1, progression)) * 100)}%`
          : "Not started"
  } else if (requestUuid && serverUuid) {
    href = requestDetailHref(serverUuid, requestUuid)
    state = "Requested"
  } else if (entry && !entry.released && entry.releaseDate) {
    const date = new Date(`${entry.releaseDate}T00:00:00Z`).toLocaleDateString(
      undefined,
      { dateStyle: "medium", timeZone: "UTC" },
    )
    state = `Out ${date}`
  } else if (entry?.released && serverUuid && requestsEnabled) {
    getHref = requestPickerHref(serverUuid, {
      kind: successorSource ? "successor" : "gap",
      input: successorSource
        ? { seriesUuid, sourceBookUuid: successorSource }
        : {
            seriesUuid,
            seriesName: entry.work.series.name,
            position: entry.position,
          },
      work: entry.work,
      resolved: true,
    })
  } else {
    state = "Not on your shelf"
  }

  const number = position === null ? "Unnumbered" : `#${position}`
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
            ? position === null
              ? "Next in series"
              : `Next in series · ${number}`
            : number}
        </Text>
        <Text className="font-semibold">{title}</Text>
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
        behind && "opacity-60",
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
      {featured && book && (
        <View className="px-4 pb-4">
          <SeriesBookAction book={book} />
        </View>
      )}
    </View>
  )
}
