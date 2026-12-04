import { Link } from "expo-router"
import { useState } from "react"
import { View } from "react-native"

import type { BookWithRelations } from "@/database/books"
import { describeError } from "@/describeError"
import { useAvailableFormats } from "@/hooks/useAvailableFormats"
import { useCatalogBookRequest } from "@/hooks/useCatalogBookRequest"
import { useDownloadedFormats } from "@/hooks/useDownloadedFormats"
import { useRequestsEnabled } from "@/hooks/useBookRequests"
import { useSeriesProgress } from "@/hooks/useSeriesProgress"
import { useAppSelector } from "@/store/appState"
import { useDownloadBookMutation } from "@/store/localApi"
import { getRequestCard } from "@/store/requestCard"
import { requestDetailHref } from "@/store/requestNavigation"
import { catalogBookPickerHref } from "@/store/seriesRequests"
import { getFeaturedSeries } from "@/store/seriesProgress"

import { SeriesRequestActions } from "./RequestEntryActions"
import { SeriesProgressBar } from "./SeriesProgressBar"
import { getBookDownloadState } from "./bookDownloadState"
import {
  bookSeriesPositionLabel,
  formatSeriesReleaseDate,
  seriesAnnouncementLabel,
  seriesCardLabel,
  seriesNextLabel,
} from "./seriesLabel"
import { Button } from "./ui/button"
import { Text } from "./ui/text"

/** The same offline-aware primary action on the series page and book page. */
export function SeriesBookAction({ book }: { book: BookWithRelations }) {
  const downloaded = useDownloadedFormats(book)
  const available = useAvailableFormats(book)
  const activity = useAppSelector((state) => state.transferFeedback.download)
  const [downloadBook, { isLoading }] = useDownloadBookMutation()
  const [error, setError] = useState<string | null>(null)
  const readFormat = downloaded.includes("readaloud")
    ? "readaloud"
    : downloaded.includes("ebook")
      ? "ebook"
      : null
  const listenFormat = readFormat
    ? null
    : downloaded.includes("audiobook")
      ? "audiobook"
      : null
  const format =
    available.find(
      (candidate) =>
        (candidate !== "readaloud" || book.readaloud?.status === "ALIGNED") &&
        ["QUEUED", "DOWNLOADING", "PAUSED", "ERROR"].includes(
          book[candidate]!.downloadStatus,
        ),
    ) ??
    (available.includes("readaloud") && book.readaloud?.status === "ALIGNED"
      ? "readaloud"
      : available.includes("ebook")
        ? "ebook"
        : available.includes("audiobook")
          ? "audiobook"
          : null)
  const downloadState = format
    ? getBookDownloadState(book, format, activity)
    : null
  const canDownload =
    downloadState?.action === "download" ||
    downloadState?.action === "retry" ||
    downloadState?.canResume

  return (
    <View className="gap-2">
      <View className="flex-row flex-wrap gap-2">
        {readFormat && (
          <Link
            href={{
              pathname: "/read/[uuid]",
              params: { uuid: book.uuid, format: readFormat },
            }}
            asChild
          >
            <Button size="sm" accessibilityLabel={`Read ${book.title}`}>
              <Text>Read</Text>
            </Button>
          </Link>
        )}
        {listenFormat && (
          <Link
            href={{
              pathname: "/listen/[uuid]",
              params: { uuid: book.uuid, format: listenFormat },
            }}
            asChild
          >
            <Button size="sm" accessibilityLabel={`Listen to ${book.title}`}>
              <Text>Listen</Text>
            </Button>
          </Link>
        )}
        {!readFormat && !listenFormat && (
          <Button
            size="sm"
            disabled={isLoading || !canDownload}
            accessibilityLabel={`${downloadState?.canResume ? "Resume download for" : "Download"} ${book.title}`}
            onPress={async () => {
              if (!format || !canDownload) return
              setError(null)
              try {
                await downloadBook({ bookUuid: book.uuid, format }).unwrap()
              } catch (cause) {
                setError(describeError(cause))
              }
            }}
          >
            <Text>
              {isLoading
                ? "Queuing…"
                : downloadState?.canResume
                  ? "Resume download"
                  : downloadState?.action === "retry"
                    ? "Try again"
                    : canDownload
                      ? "Download"
                      : (downloadState?.label ?? "Not available")}
            </Text>
          </Button>
        )}
      </View>
      {error && (
        <Text
          className="text-destructive text-sm"
          accessibilityLiveRegion="polite"
        >
          {error}
        </Text>
      )}
    </View>
  )
}

export function SeriesProgressSection({ book }: { book: BookWithRelations }) {
  const membership = getFeaturedSeries(book)
  const allSeries = useSeriesProgress(undefined, membership !== null)
  const series = allSeries.find((entry) => entry.uuid === membership?.uuid)
  const catalog = series?.catalog
  const catalogNext = catalog?.next
  const serverUuid = book.serverUuid ?? undefined
  const request = useCatalogBookRequest(
    serverUuid,
    catalogNext?.book ? undefined : catalogNext?.entry,
    true,
  )
  const requestsEnabled = useRequestsEnabled(
    catalog && catalogNext && !catalogNext.book ? serverUuid : undefined,
  )
  if (!membership) return null
  const label = bookSeriesPositionLabel(book, membership, series)
  const announcedNext = catalog?.announced?.entry
  const announced = seriesAnnouncementLabel(announcedNext)
  const showLegacyNext =
    !catalog &&
    (book.status?.name === "Read" ||
      (membership.position !== null &&
        membership.position === series?.furthestRead))
  const next = showLegacyNext ? series?.next : null
  const catalogChoice = catalogNext?.entry ?? announcedNext
  const nextLabel = catalogChoice
    ? seriesNextLabel(catalogChoice, catalogNext?.book?.title)
    : next
      ? `Next in series: ${next.title}`
      : null
  const ownedNext = catalogNext?.book ?? next

  return (
    <View className="mb-4 gap-2 self-stretch">
      <Link
        href={{ pathname: "/series/[uuid]", params: { uuid: membership.uuid } }}
        asChild
      >
        <Button variant="link" className="h-auto justify-start px-0 py-2">
          <Text className="text-primary flex-1 text-left">
            {membership.name ?? "Series"}
          </Text>
        </Button>
      </Link>
      {(label || nextLabel) && (
        <Text className="text-muted-foreground text-sm">
          {[label, nextLabel].filter(Boolean).join(" · ")}
        </Text>
      )}
      {catalog && series && (
        <SeriesProgressBar
          rows={catalog.rows}
          progressLabel={seriesCardLabel(series)}
        />
      )}
      <View className="items-start gap-2">
        {ownedNext ? (
          <SeriesBookAction book={ownedNext} />
        ) : serverUuid && request ? (
          <Link href={requestDetailHref(serverUuid, request.uuid)} asChild>
            <Button size="flex" variant="outline">
              <Text>Requested · {getRequestCard(request).status}</Text>
            </Button>
          </Link>
        ) : catalog && catalogNext && serverUuid && requestsEnabled ? (
          <Link
            href={catalogBookPickerHref(
              serverUuid,
              catalog.summary.uuid,
              catalogNext.entry,
            )}
            asChild
          >
            <Button
              size="sm"
              accessibilityLabel={`Get ${catalogNext.entry.work.title}`}
            >
              <Text>Get</Text>
            </Button>
          </Link>
        ) : !catalogNext && announcedNext?.releaseDate ? (
          <Text className="text-muted-foreground text-sm">
            Out {formatSeriesReleaseDate(announcedNext.releaseDate)}
          </Text>
        ) : catalogNext ? (
          <Text className="text-muted-foreground text-sm">
            Not in your library
          </Text>
        ) : null}
      </View>
      {catalogNext && announced && (
        <Text className="text-muted-foreground text-sm">{announced}</Text>
      )}
      {series && !catalog && !ownedNext && (
        <SeriesRequestActions
          seriesUuid={membership.uuid}
          series={series}
          book={book}
        />
      )}
    </View>
  )
}
