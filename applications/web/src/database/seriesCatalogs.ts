import { sql } from "kysely"
import { jsonArrayFrom } from "kysely/helpers/sqlite"

import { type SeriesSummary } from "@/catalog/seriesSummaryTypes"
import { type UUID } from "@/uuid"

import { db } from "./connection"
import { bookVisibleTo } from "./shelfFilter"

export function getSeriesCatalogBooks(seriesUuid: UUID) {
  return db
    .selectFrom("bookToSeries")
    .innerJoin("book", "book.uuid", "bookToSeries.bookUuid")
    .where("bookToSeries.seriesUuid", "=", seriesUuid)
    .select(["book.uuid", "book.title", "bookToSeries.position"])
    .select((eb) =>
      jsonArrayFrom(
        eb
          .selectFrom("bookToCreator")
          .innerJoin("creator", "creator.uuid", "bookToCreator.creatorUuid")
          .select("creator.name")
          .whereRef("bookToCreator.bookUuid", "=", "book.uuid")
          .where("bookToCreator.role", "=", "aut"),
      ).as("authors"),
    )
    .orderBy("book.id")
    .execute()
}

export type StoredSeriesSummary = Omit<SeriesSummary, "copies"> & {
  titleMatches: SeriesSummary["copies"]
}

export function getStaleSeriesCatalogs(cutoff: string) {
  return db
    .selectFrom("series")
    .leftJoin(
      "seriesCatalogSummary",
      "seriesCatalogSummary.seriesUuid",
      "series.uuid",
    )
    .where((eb) =>
      eb.or([
        eb("seriesCatalogSummary.checkedAt", "is", null),
        eb("seriesCatalogSummary.checkedAt", "<=", cutoff),
      ]),
    )
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom("bookToSeries")
          .select("bookToSeries.bookUuid")
          .whereRef("bookToSeries.seriesUuid", "=", "series.uuid"),
      ),
    )
    .select("series.uuid")
    .orderBy("seriesCatalogSummary.checkedAt")
    .execute()
}

export async function saveSeriesSummary(summary: StoredSeriesSummary) {
  const { uuid, status, checkedAt, books, titleMatches } = summary
  const values = {
    status,
    checkedAt,
    books: JSON.stringify(books),
    titleMatches: JSON.stringify(titleMatches),
  }
  await db
    .insertInto("seriesCatalogSummary")
    .columns(["seriesUuid", "status", "checkedAt", "books", "titleMatches"])
    .expression((eb) =>
      eb
        .selectFrom("series")
        // A series can be removed while the catalog lookup is in flight.
        .where("series.uuid", "=", uuid)
        .select((eb) => [
          "series.uuid as seriesUuid",
          eb.val(values.status).as("status"),
          eb.val(values.checkedAt).as("checkedAt"),
          eb.val(values.books).as("books"),
          eb.val(values.titleMatches).as("titleMatches"),
        ]),
    )
    .onConflict((oc) =>
      oc.column("seriesUuid").doUpdateSet((eb) => ({
        status: eb.ref("excluded.status"),
        checkedAt: eb.ref("excluded.checkedAt"),
        books: eb.ref("excluded.books"),
        titleMatches: eb.ref("excluded.titleMatches"),
      })),
    )
    .execute()
}

/** Both series visibility and copy visibility come from current library access. */
export async function getReaderSeriesSummaries(
  userId: UUID,
  seriesUuid?: UUID,
): Promise<SeriesSummary[]> {
  let query = db
    .selectFrom("seriesCatalogSummary")
    .innerJoin(
      "bookToSeries",
      "bookToSeries.seriesUuid",
      "seriesCatalogSummary.seriesUuid",
    )
    .where((eb) => bookVisibleTo(eb, "bookToSeries.bookUuid", userId))
  if (seriesUuid !== undefined) {
    query = query.where("seriesCatalogSummary.seriesUuid", "=", seriesUuid)
  }
  const rows = await query
    .groupBy("seriesCatalogSummary.seriesUuid")
    .select([
      "seriesCatalogSummary.seriesUuid as uuid",
      "seriesCatalogSummary.status",
      "seriesCatalogSummary.checkedAt",
      "seriesCatalogSummary.books",
      "seriesCatalogSummary.titleMatches",
    ])
    .select(
      sql<{ bookUuid: UUID; position: number | null }[]>`
      json_group_array(json_object(
        'bookUuid', ${sql.ref("bookToSeries.bookUuid")},
        'position', ${sql.ref("bookToSeries.position")}
      ))
    `.as("visibleBooks"),
    )
    .execute()

  return rows.map(({ titleMatches, visibleBooks, ...summary }) => {
    const copies: SeriesSummary["copies"] = {}
    const claimedByTitle = new Set<number>()
    for (const { bookUuid } of visibleBooks) {
      const position = titleMatches[bookUuid]
      if (position === undefined) continue
      copies[bookUuid] = position
      claimedByTitle.add(position)
    }
    const positions = new Set(summary.books.map(({ position }) => position))
    for (const { bookUuid, position } of visibleBooks) {
      if (
        copies[bookUuid] === undefined &&
        position !== null &&
        !claimedByTitle.has(position) &&
        positions.has(position)
      )
        copies[bookUuid] = position
    }
    return { ...summary, copies }
  })
}
