import { sql } from "kysely"
import { jsonArrayFrom } from "kysely/helpers/sqlite"

import { db } from "@/database/connection"
import { logger } from "@/logging"
import { type UUID } from "@/uuid"

import {
  AUDIBLE_PAGE_SIZE,
  findAudibleRatingEdition,
  getAudibleRatings,
} from "./audible"
import { type BookRating } from "./ratingTypes"

const DAY_MS = 86_400_000

function getDueBooks(now: number) {
  return db
    .selectFrom("book")
    .leftJoin("bookCatalogRating", "bookCatalogRating.bookUuid", "book.uuid")
    .where((eb) =>
      eb.or([
        eb("bookCatalogRating.checkedAt", "is", null),
        eb.and([
          eb("bookCatalogRating.asin", "is not", null),
          eb("bookCatalogRating.checkedAt", "<=", now - DAY_MS),
        ]),
        eb("bookCatalogRating.checkedAt", "<=", now - 7 * DAY_MS),
      ]),
    )
    .select([
      "book.uuid",
      "book.title",
      "book.language",
      "bookCatalogRating.asin as previousAsin",
    ])
    .select((eb) => [
      jsonArrayFrom(
        eb
          .selectFrom("bookToCreator")
          .innerJoin("creator", "creator.uuid", "bookToCreator.creatorUuid")
          .select("creator.name")
          .whereRef("bookToCreator.bookUuid", "=", "book.uuid")
          .where("bookToCreator.role", "=", "aut"),
      ).as("authors"),
      eb
        .selectFrom("identifier")
        .innerJoin(
          "identifierType",
          "identifierType.uuid",
          "identifier.identifierTypeUuid",
        )
        .select(sql<string>`upper(trim(identifier.value))`.as("asin"))
        .whereRef("identifier.bookUuid", "=", "book.uuid")
        .where("identifierType.kind", "=", "audible")
        .where(sql<boolean>`length(trim(identifier.value)) = 10`)
        .where(
          sql<boolean>`upper(trim(identifier.value)) not glob '*[^A-Z0-9]*'`,
        )
        // The recording's tag is more specific than a book-level identifier.
        .orderBy(sql`identifier.audiobook_uuid is null`)
        .orderBy("identifier.uuid")
        .limit(1)
        .as("ownAsin"),
    ])
    .orderBy("bookCatalogRating.checkedAt")
    .orderBy("book.uuid")
    .execute()
}

async function saveRating(
  uuid: UUID,
  asin: string | null,
  rating: BookRating | null,
  checkedAt: number,
) {
  await db
    .insertInto("bookCatalogRating")
    .columns(["bookUuid", "asin", "rating", "checkedAt"])
    .expression((eb) =>
      eb
        .selectFrom("book")
        // The book may have been deleted while the lookup was in flight.
        .where("book.uuid", "=", uuid)
        .select((eb) => [
          "book.uuid as bookUuid",
          eb.val(asin).as("asin"),
          eb.val(rating && JSON.stringify(rating)).as("rating"),
          eb.val(checkedAt).as("checkedAt"),
        ]),
    )
    .onConflict((oc) =>
      oc.column("bookUuid").doUpdateSet((eb) => ({
        asin: eb.ref("excluded.asin"),
        rating: eb.ref("excluded.rating"),
        checkedAt: eb.ref("excluded.checkedAt"),
      })),
    )
    .execute()
}

/** Refresh due books without relying on the long-lived catalog metadata cache. */
export async function refreshStaleLibraryRatings(
  now = Date.now(),
): Promise<void> {
  const due = await getDueBooks(now)
  const byAsin = new Map<string, UUID[]>()
  for (const book of due) {
    const asin = book.ownAsin ?? book.previousAsin
    if (!asin) continue
    const books = byAsin.get(asin)
    if (books) books.push(book.uuid)
    else byAsin.set(asin, [book.uuid])
  }

  const editions = [...byAsin.entries()]
  for (let offset = 0; offset < editions.length; offset += AUDIBLE_PAGE_SIZE) {
    const batch = editions.slice(offset, offset + AUDIBLE_PAGE_SIZE)
    try {
      const ratings = await getAudibleRatings(batch.map(([asin]) => asin))
      for (const [asin, uuids] of batch) {
        for (const uuid of uuids) {
          await saveRating(uuid, asin, ratings.get(asin) ?? null, now)
        }
      }
    } catch (err) {
      logger.warn({ err }, "Failed to refresh a batch of Audible ratings")
    }
  }

  // Search through unmatched books in order instead of queuing a network burst.
  for (const book of due) {
    if (book.ownAsin || book.previousAsin) continue
    try {
      const edition = await findAudibleRatingEdition({
        title: book.title,
        authors: book.authors.map(({ name }) => name),
        language: book.language,
      })
      await saveRating(
        book.uuid,
        edition?.asin ?? null,
        edition?.rating ?? null,
        now,
      )
    } catch (err) {
      logger.warn(
        { err, bookUuid: book.uuid },
        "Failed to resolve Audible rating",
      )
    }
  }
}
