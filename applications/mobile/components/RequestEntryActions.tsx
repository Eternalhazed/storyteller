import { skipToken } from "@reduxjs/toolkit/query"
import { Link } from "expo-router"
import { View } from "react-native"

import { type BookWithRelations } from "@/database/books"
import { useRequestsEnabled } from "@/hooks/useBookRequests"
import { getRequestCard } from "@/store/requestCard"
import {
  parseRequestUuid,
  requestDetailHref,
  requestListHref,
  requestPickerHref,
} from "@/store/requestNavigation"
import { serverApi } from "@/store/serverApi"
import { getFeaturedSeries, type SeriesProgress } from "@/store/seriesProgress"
import { type UUID } from "@/uuid"

import { hasActiveHomeActivity } from "./homeRequestActivity"
import { Button } from "./ui/button"
import { Text } from "./ui/text"

export function RequestsSettingsLink({ serverUuid }: { serverUuid: UUID }) {
  const enabled = useRequestsEnabled(serverUuid)
  return (
    enabled && (
      <Link href={requestListHref(serverUuid)} asChild>
        <Button variant="outline" size="flex" className="my-2">
          <Text>Requests</Text>
        </Button>
      </Link>
    )
  )
}

export function SeriesRequestActions({
  seriesUuid: rawSeriesUuid,
  series,
  book,
}: {
  seriesUuid: string
  series: SeriesProgress
  book?: BookWithRelations
}) {
  const seriesUuid = parseRequestUuid(rawSeriesUuid)
  const last =
    series.books.findLast((entry) =>
      entry.series.some(
        (membership) =>
          membership.uuid === seriesUuid && membership.position !== null,
      ),
    ) ?? (!book || series.books.length === 1 ? series.books.at(-1) : undefined)
  const serverUuid = (book ?? last ?? series.books[0])?.serverUuid
  const enabled = useRequestsEnabled(serverUuid)
  if (!seriesUuid || !serverUuid || !enabled) return null

  const position =
    book &&
    series.nextMissing !== null &&
    series.missing.includes(series.nextMissing)
      ? series.nextMissing
      : null
  const showSuccessor =
    last?.serverUuid === serverUuid && (!book || book.uuid === last.uuid)
  if (position === null && !showSuccessor) return null

  const authors =
    position === null
      ? []
      : [
          ...new Set(
            series.books.flatMap((entry) =>
              entry.authors.map(({ name }) => name),
            ),
          ),
        ]
  const seriesName = series.name
  return (
    <View className="flex-row flex-wrap gap-2">
      {position !== null && (
        <Link
          href={requestPickerHref(serverUuid, {
            kind: "gap",
            input: { seriesUuid, seriesName, position },
            work: {
              title: `${seriesName} #${position}`,
              authors,
              series: { name: seriesName, position },
            },
          })}
          asChild
        >
          <Button variant="outline" size="sm">
            <Text>Get #{position}</Text>
          </Button>
        </Link>
      )}
      {showSuccessor && (
        <Link
          href={requestPickerHref(serverUuid, {
            kind: "successor",
            input: { seriesUuid, sourceBookUuid: last.uuid },
            work: {
              title: seriesName,
              authors: last.authors.map(({ name }) => name),
              series: { name: seriesName, position: null },
            },
          })}
          asChild
        >
          <Button variant="outline" size="sm">
            <Text>Get next book</Text>
          </Button>
        </Link>
      )}
    </View>
  )
}

export function MissingFormatRequestAction({
  book,
  focused,
}: {
  book: BookWithRelations
  focused: boolean
}) {
  const { serverUuid } = book
  const enabled = useRequestsEnabled(serverUuid)
  const requestArgs =
    serverUuid && enabled ? { serverUuid, open: true as const } : skipToken
  const {
    currentData: requests,
    isUninitialized,
    isLoading,
  } = serverApi.endpoints.listRequests.useQueryState(requestArgs)
  const request = requests?.find(
    (entry) =>
      entry.kind === "add_format" &&
      entry.bookUuid === book.uuid &&
      !entry.closedAt,
  )
  serverApi.endpoints.listRequests.useQuerySubscription(
    focused ? requestArgs : skipToken,
    {
      pollingInterval: request && hasActiveHomeActivity([request]) ? 5_000 : 0,
      refetchOnMountOrArgChange: true,
    },
  )
  if (!serverUuid || !enabled) return null
  if (request) {
    const { status } = getRequestCard(request)
    return (
      <Link href={requestDetailHref(serverUuid, request.uuid)} asChild>
        <Button
          variant="outline"
          size="flex"
          accessibilityRole="link"
          accessibilityLabel={`Request details for ${book.title}. ${status}`}
          className="self-start"
        >
          <Text className="shrink">{status}</Text>
        </Button>
      </Link>
    )
  }
  if (isUninitialized || isLoading || !!book.ebook === !!book.audiobook)
    return null

  const format = book.ebook ? "audio" : "ebook"
  const series = getFeaturedSeries(book)
  const seriesUuid = parseRequestUuid(series?.uuid)
  return (
    <Link
      href={requestPickerHref(serverUuid, {
        kind: "add_format",
        input: seriesUuid ? { seriesUuid } : {},
        bookUuid: book.uuid,
        format,
        work: {
          title: book.title,
          authors: book.authors.map(({ name }) => name),
          language: book.language,
          series: series?.name
            ? { name: series.name, position: series.position }
            : null,
        },
      })}
      asChild
    >
      <Button variant="outline" className="self-start">
        <Text>{format === "audio" ? "Add narration" : "Add ebook"}</Text>
      </Button>
    </Link>
  )
}
