import assert from "node:assert/strict"

import { test } from "vitest"

import {
  type SeriesSummary,
  type SeriesSummaryBook,
} from "@storyteller/web/src/catalog/seriesSummaryTypes"

import {
  seriesAnnouncementLabel,
  seriesCardLabel,
  seriesCoverLabel,
  seriesNextLabel,
} from "@/components/seriesLabel"
import { type UUID } from "@/uuid"
import {
  getFeaturedSeries,
  getSeriesProgress,
  getSeriesProgressByUuid,
  nextCatalogBookAfter,
  nextCatalogBookAfterFinish,
  nextInSeriesAfter,
  seriesPosition,
  type SeriesMembership,
} from "./seriesProgress"

function book(
  position: number | null,
  status: string | null = "To read",
  seriesUuid = "sharpe",
) {
  const membership: SeriesMembership = {
    uuid: seriesUuid,
    name: seriesUuid === "sharpe" ? "Sharpe" : seriesUuid,
    position,
    featured: "true",
  }
  return {
    uuid: `${seriesUuid}-${position ?? "unnumbered"}`,
    title: `${seriesUuid} ${position ?? "unnumbered"}`,
    status: status === null ? null : { name: status },
    position: { timestamp: 0, locator: { locations: { totalProgression: 0 } } },
    series: [membership],
  }
}

function sharpeBooks() {
  const finished = new Set([6, 10, 11, 12, 14, 15, 16, 18, 19])
  const reading = new Set([3, 8, 9, 13, 17, 20, 22])
  return [3, ...Array.from({ length: 17 }, (_, index) => index + 6)]
    .map((position) =>
      book(
        position,
        finished.has(position)
          ? "Read"
          : reading.has(position)
            ? "Reading"
            : "To read",
      ),
    )
    .concat(book(null))
}

test("Sharpe uses the furthest finished volume, not the earliest unfinished volume", () => {
  const books = sharpeBooks().reverse()
  const original = [...books]
  books.find((entry) => entry.uuid === "sharpe-3")!.position.timestamp = 900
  books.find((entry) => entry.uuid === "sharpe-20")!.position.timestamp = 500
  const series = getSeriesProgressByUuid(books, "sharpe")
  assert.ok(series)
  assert.equal(series.name, "Sharpe")
  assert.equal(series.furthestRead, 19)
  assert.deepEqual(
    series.ahead.map((entry) => entry.series[0]!.position),
    [20, 21, 22],
  )
  assert.deepEqual(
    series.behind.map((entry) => entry.series[0]!.position),
    [3, 7, 8, 9, 13, 17, 20, 21],
  )
  assert.equal(series.next?.uuid, "sharpe-20")
  assert.deepEqual(series.missing, [1, 2, 4, 5])
  assert.equal(series.nextMissing, null)
  assert.equal(series.state, "inProgress")
  assert.equal(series.lastActivity, 900)
  assert.equal(series.owned, 19)
  assert.deepEqual(
    series.books.map((entry) => entry.series[0]!.position),
    [3, ...Array.from({ length: 17 }, (_, index) => index + 6), null],
  )
  assert.deepEqual(books, original)
  assert.equal(seriesCardLabel(series), "3 ahead")
  assert.equal(
    seriesCoverLabel(
      books.find((entry) => entry.uuid === "sharpe-21")!,
      [series],
    ),
    "Book 21 · 19 on your shelf",
  )
})

test("untouched series is not started, with ordered candidates and all owned books counted", () => {
  const books = [book(3), book(null), book(1), book(2)]
  const [series] = getSeriesProgress(books)
  assert.ok(series)
  assert.equal(series.state, "notStarted")
  assert.equal(series.furthestRead, null)
  assert.equal(series.next, books[2])
  assert.equal(series.ahead.length, 3)
  assert.deepEqual(series.behind, [])
  assert.equal(series.nextMissing, null)
  assert.equal(seriesCardLabel(series), "Not started · 4")
  assert.equal(
    seriesCoverLabel(books[0]!, [series]),
    "Book 3 · 4 on your shelf",
  )
})

test("Reading without any Read books starts the series at its first unfinished volume", () => {
  const books = [book(3, "Reading"), book(1), book(2)]
  const [series] = getSeriesProgress(books)
  assert.ok(series)
  assert.equal(series.state, "inProgress")
  assert.equal(series.furthestRead, null)
  assert.deepEqual(series.ahead, [books[1], books[2], books[0]])
  assert.equal(series.next, books[1])
})

test("progress starts a series but even 100% progress does not finish a book", () => {
  const first = book(1, null)
  first.position.locator.locations.totalProgression = 1
  const second = book(2)
  const [series] = getSeriesProgress([second, first])
  assert.ok(series)
  assert.equal(series.state, "inProgress")
  assert.equal(series.furthestRead, null)
  assert.equal(series.next, first)
  assert.equal(series.ahead.length, 2)
})

test("caught up ignores unfinished earlier books and reports the next missing number", () => {
  const earlier = book(1, "Reading")
  const furthest = book(3, "Read")
  const [series] = getSeriesProgress([furthest, earlier])
  assert.ok(series)
  assert.equal(series.state, "caughtUp")
  assert.deepEqual(series.ahead, [])
  assert.deepEqual(series.behind, [earlier])
  assert.equal(series.next, null)
  assert.deepEqual(series.missing, [2])
  assert.equal(series.nextMissing, 4)
  assert.equal(seriesCardLabel(series), "#4 not in library")
  assert.equal(seriesCoverLabel(furthest, [series]), "Book 3 · 2 on your shelf")
})

test("unnumbered books stay listed but never become ordered candidates or finished anchors", () => {
  const finishedExtra = book(null, "Read")
  const first = book(1)
  const [series] = getSeriesProgress([finishedExtra, first])
  assert.ok(series)
  assert.equal(series.furthestRead, null)
  assert.equal(series.state, "inProgress")
  assert.deepEqual(series.books, [first, finishedExtra])
  assert.deepEqual(series.ahead, [first])
  assert.equal(
    nextInSeriesAfter([finishedExtra, first], finishedExtra.uuid),
    null,
  )
  const [onlyExtra] = getSeriesProgress([book(null, "Reading")])
  assert.ok(onlyExtra)
  assert.equal(onlyExtra.state, "caughtUp")
  assert.equal(onlyExtra.nextMissing, null)
  assert.equal(seriesCardLabel(onlyExtra), "Caught up")
})

test("decimal positions participate in ordering but do not own or invent integer volumes", () => {
  const first = book(1, "Read")
  const novella = book(1.5)
  const third = book(3)
  const lateExtra = book(4.5)
  const [series] = getSeriesProgress([lateExtra, third, novella, first])
  assert.ok(series)
  assert.deepEqual(series.ahead, [novella, third, lateExtra])
  assert.equal(series.next, novella)
  assert.deepEqual(series.missing, [2])
  assert.equal(series.nextMissing, null)
  const [fractionalFinish] = getSeriesProgress([book(1.5, "Read"), book(1)])
  assert.ok(fractionalFinish)
  assert.equal(fractionalFinish.furthestRead, 1.5)
  assert.equal(fractionalFinish.nextMissing, null)
  assert.equal(seriesCardLabel(fractionalFinish), "Caught up")
})

test("a series on one server cannot fill a gap for the same series on another", () => {
  const first = { ...book(1, "Read"), serverUuid: "one" }
  const third = { ...book(3), serverUuid: "one" }
  const elsewhere = { ...book(2), serverUuid: "two" }
  const [local, remote] = getSeriesProgress([first, third, elsewhere])
  assert.deepEqual(local?.books, [first, third])
  assert.equal(local?.nextMissing, 2)
  assert.deepEqual(remote?.books, [elsewhere])
  assert.equal(nextInSeriesAfter([first, third, elsewhere], first.uuid), null)
})

test("a known missing volume blocks a later owned volume, both from Home and after finishing", () => {
  const first = book(1, "Read")
  const third = book(3)
  const [series] = getSeriesProgress([third, first])
  assert.equal(series?.next, null)
  assert.equal(series?.nextMissing, 2)
  assert.equal(series?.state, "inProgress")
  assert.equal(nextInSeriesAfter([first, third], first.uuid), null)
})

test("books at the completed position are neither ahead nor below the furthest volume", () => {
  const [series] = getSeriesProgress([
    book(2, "Read"),
    { ...book(2), uuid: "alternate" },
    book(1),
    book(3),
  ])
  assert.ok(series)
  assert.equal(series.ahead.length, 1)
  assert.equal(series.behind.length, 1)
  assert.equal(seriesCardLabel(series), "1 left")
})

test("nextInSeriesAfter follows the book rather than the series' furthest completed volume", () => {
  const books = [book(1, "Read"), book(2), book(3, "Read"), book(4)]
  assert.equal(nextInSeriesAfter(books, books[0]!.uuid), books[1])
  assert.equal(getSeriesProgress(books)[0]!.next, books[3])
  assert.equal(nextInSeriesAfter(books, books[3]!.uuid), null)
  assert.equal(nextInSeriesAfter(books, "missing"), null)
})

test("featured series wins over the first series, with first-series fallback", () => {
  const first = book(1, "Read", "other")
  first.series[0]!.featured = "false"
  first.series.push({
    uuid: "sharpe",
    name: "Sharpe",
    position: 19,
    featured: "true",
  })
  const otherNext = book(2, "To read", "other")
  const sharpeNext = book(20)
  assert.equal(getFeaturedSeries(first)?.uuid, "sharpe")
  assert.equal(
    nextInSeriesAfter([first, otherNext, sharpeNext], first.uuid),
    sharpeNext,
  )
  assert.equal(seriesCoverLabel(first), "Sharpe #19")
  first.series[1]!.featured = "false"
  assert.equal(
    nextInSeriesAfter([first, otherNext, sharpeNext], first.uuid),
    otherNext,
  )
  assert.equal(seriesCoverLabel(first), "other #1")
})

test("grouping uses UUIDs, keeps shared membership, and handles empty and unrelated books", () => {
  const first = book(1, "Read")
  first.series.push({
    uuid: "other",
    name: "Sharpe",
    position: 5,
    featured: "false",
  })
  const second = book(2)
  const noSeries = { ...book(null), series: [] }
  const series = getSeriesProgress([first, second, noSeries])
  assert.equal(series.length, 2)
  assert.equal(series[0]!.owned, 2)
  assert.equal(series[1]!.owned, 1)
  assert.equal(seriesCoverLabel(noSeries, series), null)
  assert.equal(getSeriesProgressByUuid([first], "missing"), null)
  assert.equal(nextInSeriesAfter([noSeries], noSeries.uuid), null)
  assert.deepEqual(getSeriesProgress([]), [])
})

test("next missing is reported separately from owned-range gaps", () => {
  const [series] = getSeriesProgress([book(1, "Read"), book(null)])
  assert.ok(series)
  assert.deepEqual(series.missing, [])
  assert.equal(series.nextMissing, 2)
  assert.equal(seriesCardLabel(series), "#2 not in library")
})

const id = (value: number): UUID => `00000000-0000-0000-0000-${value}`
const serverUuid = id(90)
const seriesUuid = id(99)

function catalogBook(
  position: number,
  releaseDate: string | null = null,
): SeriesSummaryBook {
  return {
    position,
    coverUrl: null,
    releaseDate,
    released: releaseDate === null,
    work: {
      title: `Catalog book ${position}`,
      authors: ["A. Writer"],
      series: { name: "Catalog Series", position },
      language: "en",
      ids: { catalog: `fixture-${position}` },
    },
  }
}

function copy(position: number, status = "To read") {
  return {
    ...book(position, status, seriesUuid),
    uuid: id(position),
    serverUuid,
  }
}

function snapshot(
  books: SeriesSummaryBook[],
  copies: SeriesSummary["copies"],
  status: SeriesSummary["status"] = "found",
) {
  return new Map([
    [
      serverUuid,
      new Map([
        [
          seriesUuid,
          {
            uuid: seriesUuid,
            status,
            checkedAt: "2027-10-09T18:35:00.000Z",
            books,
            copies,
          },
        ],
      ]),
    ],
  ])
}

test("catalog numbering and the furthest started volume keep a missing next ahead of later owned copies", () => {
  const wrongEdition = copy(2, "Read")
  const reading = copy(1)
  reading.position.locator.locations.totalProgression = 0.25
  const read = copy(9, "Read")
  const later = copy(6)
  const earlier = copy(3)
  const entries = [1, 2, 4, 5, 6].map((n) => catalogBook(n))
  entries.push(catalogBook(7, "2027-10-12"))
  const summaries = snapshot(entries, {
    [reading.uuid]: 4,
    [read.uuid]: 1,
    [earlier.uuid]: 2,
  })
  const [series] = getSeriesProgress(
    [wrongEdition, later, reading, earlier, read],
    summaries,
    "2027-10-09",
  )
  assert.ok(series?.catalog)
  assert.equal(seriesPosition(reading, seriesUuid, series.catalog.summary), 4)
  assert.equal(seriesPosition(later, seriesUuid, series.catalog.summary), 6)
  assert.equal(series.furthestRead, 1)
  assert.equal(series.catalog.furthestReading, 4)
  assert.deepEqual(series.behind, [earlier])
  assert.equal(series.catalog.next?.entry.position, 5)
  assert.equal(series.next, null)
  assert.equal(
    seriesNextLabel(series.catalog.next!.entry),
    "Next: #5 Catalog book 5",
  )
  assert.equal(seriesCoverLabel(reading, [series]), "Book 4 of 5")
  assert.equal(
    seriesCardLabel(series),
    "Read 1 of 5 · 4 on your shelf · 1 not in your library",
  )
  assert.equal(series.catalog.announced?.entry.position, 7)
  const mediumDate = new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(Date.UTC(2027, 9, 12, 12))
  assert.equal(
    seriesAnnouncementLabel(series.catalog.announced?.entry),
    `#7 out ${mediumDate}`,
  )
})

test("an unreleased volume is skipped unless owned, and a cached announcement becomes available on its UTC date", () => {
  const first = copy(1, "Read")
  const earlyCopy = copy(3)
  const summaries = snapshot(
    [
      catalogBook(1),
      catalogBook(2, "2027-10-12"),
      catalogBook(3, "2027-10-13"),
    ],
    {},
  )
  const [early] = getSeriesProgress([first, earlyCopy], summaries, "2027-10-11")
  assert.equal(early?.catalog?.next?.book, earlyCopy)
  assert.equal(early?.catalog?.releasedCount, 1)
  const [dayBefore] = getSeriesProgress([first], summaries, "2027-10-11")
  assert.equal(dayBefore?.catalog?.next, undefined)
  assert.equal(dayBefore?.catalog?.announced?.entry.position, 2)
  const [dayOf] = getSeriesProgress([first], summaries, "2027-10-12")
  assert.equal(dayOf?.catalog?.next?.entry.position, 2)
  assert.equal(dayOf?.catalog?.announced?.entry.position, 3)
  assert.equal(dayOf?.catalog?.releasedCount, 2)
})

test("unchecked and unlisted series keep local progression without borrowing another server's snapshot", () => {
  const first = copy(1, "Reading")
  const second = copy(2)
  const [notFound] = getSeriesProgress(
    [first, second],
    snapshot([], {}, "not_found"),
  )
  assert.equal(notFound?.catalog, undefined)
  assert.equal(notFound?.next, first)
  const [unchecked] = getSeriesProgress(
    [
      { ...first, serverUuid: id(91) },
      { ...second, serverUuid: id(91) },
    ],
    snapshot([catalogBook(1), catalogBook(2)], {}),
  )
  assert.equal(unchecked?.catalog, undefined)
  assert.equal(unchecked?.next?.uuid, first.uuid)
})

test("a later prequel remains in the listing but does not count or displace the first book", () => {
  const first = copy(10)
  const entries = [0, 1, 2, 3].map((position) => catalogBook(position))
  const summaries = snapshot(entries, { [first.uuid]: 1 })
  const [series] = getSeriesProgress([first], summaries, "2027-10-09")
  assert.ok(series?.catalog)
  assert.equal(seriesCoverLabel(first, [series]), "Book 1 of 3")
  assert.equal(
    seriesCardLabel(series),
    "Read 0 of 3 · 1 on your shelf · 2 not in your library",
  )
  assert.equal(series.catalog.next?.entry.position, 1)
  assert.deepEqual(series.behind, [])
  assert.deepEqual(series.missing, [2, 3])
  assert.deepEqual(
    series.catalog.mainRows.map(({ entry }) => entry.position),
    [1, 2, 3],
  )
  assert.equal(series.catalog.rows[0]?.entry.position, 0)
  assert.equal(series.catalog.rows[0]?.prequel, true)

  const prequel = copy(0, "Read")
  const [readPrequel] = getSeriesProgress([first, prequel], summaries)
  assert.ok(readPrequel?.catalog)
  assert.equal(readPrequel.state, "notStarted")
  assert.equal(readPrequel.catalog.next?.book, first)
  assert.equal(seriesCoverLabel(prequel, [readPrequel]), "#0 · Prequel")
})

test("position zero behaves like a normal book when no main sequence exists", () => {
  const only = copy(0)
  const [series] = getSeriesProgress([only], snapshot([catalogBook(0)], {}))
  assert.ok(series?.catalog)
  assert.equal(series.catalog.next?.book, only)
  assert.equal(series.catalog.rows[0]?.prequel, false)
  assert.equal(series.catalog.releasedCount, 1)
  assert.equal(seriesCoverLabel(only, [series]), "Book 0 of 1")
})

test("book details skip read volumes but find the next unread volume before the series anchor", () => {
  const first = copy(10)
  const second = copy(2, "Read")
  const fifth = copy(5, "Reading")
  const summaries = snapshot(
    [
      catalogBook(1),
      catalogBook(2),
      catalogBook(3, "2027-10-12"),
      catalogBook(4),
      catalogBook(5),
      catalogBook(6),
    ],
    { [first.uuid]: 1 },
  )
  const [series] = getSeriesProgress(
    [first, second, fifth],
    summaries,
    "2027-10-09",
  )
  assert.ok(series?.catalog)
  assert.equal(series.catalog.next?.entry.position, 6)
  const position = seriesPosition(first, seriesUuid, series.catalog.summary)
  const next = nextCatalogBookAfter(series.catalog.mainRows, position)
  assert.equal(next?.entry.position, 3)
  assert.equal(next?.released, false)
  assert.deepEqual(series.behind, [first])
  assert.equal(nextCatalogBookAfter(series.catalog.mainRows, 6), undefined)
})

test("finishing a book offers the released book right after it, not the series-wide next", () => {
  const first = copy(10, "Reading")
  const second = copy(2, "Read")
  const fifth = copy(5, "Reading")
  const summaries = snapshot(
    [
      catalogBook(1),
      catalogBook(2),
      catalogBook(3, "2027-10-12"),
      catalogBook(4),
      catalogBook(5),
      catalogBook(6),
    ],
    { [first.uuid]: 1 },
  )
  const [series] = getSeriesProgress(
    [first, second, fifth],
    summaries,
    "2027-10-09",
  )
  assert.ok(series?.catalog)
  assert.equal(series.catalog.next?.entry.position, 6)
  const position = seriesPosition(first, seriesUuid, series.catalog.summary)
  // #2 is read and #3 is not out yet; #5 is already started but comes later.
  const next = nextCatalogBookAfterFinish(series.catalog.mainRows, position)
  assert.equal(next?.entry.position, 4)
  assert.equal(next?.book, undefined)
  assert.equal(
    nextCatalogBookAfterFinish(series.catalog.mainRows, 4)?.book,
    fifth,
  )
  assert.equal(
    nextCatalogBookAfterFinish(series.catalog.mainRows, null),
    undefined,
  )
})
