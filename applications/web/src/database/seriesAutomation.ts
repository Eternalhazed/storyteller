import { sql } from "kysely"

import { type SeriesAutomation } from "@/catalog/seriesSummaryTypes"
import { type UUID } from "@/uuid"

import { db } from "./connection"
import { bookVisibleTo } from "./shelfFilter"
import { STATUS_READING } from "./statusKinds"

const flags = ["keepNextReady", "getNewReleases"] as const

export async function getSeriesAutomation(
  userId: UUID,
  seriesUuid: UUID,
): Promise<SeriesAutomation> {
  return (
    (await db
      .selectFrom("seriesAutomation")
      .select(flags)
      .where("userId", "=", userId)
      .where("seriesUuid", "=", seriesUuid)
      .executeTakeFirst()) ?? { keepNextReady: false, getNewReleases: false }
  )
}

export function updateSeriesAutomation(
  userId: UUID,
  seriesUuid: UUID,
  patch: Partial<SeriesAutomation>,
  now = new Date(),
): Promise<SeriesAutomation> {
  return db
    .insertInto("seriesAutomation")
    .values({
      userId,
      seriesUuid,
      ...patch,
      releasesCheckedAt: now,
    })
    .onConflict((oc) =>
      oc.columns(["userId", "seriesUuid"]).doUpdateSet((eb) => ({
        ...(patch.keepNextReady !== undefined && {
          keepNextReady: patch.keepNextReady,
        }),
        ...(patch.getNewReleases !== undefined && {
          getNewReleases: patch.getNewReleases,
        }),
        ...(patch.getNewReleases && {
          releasesCheckedAt: eb
            .case()
            .when("seriesAutomation.getNewReleases", "=", false)
            .then(eb.ref("excluded.releasesCheckedAt"))
            .else(eb.ref("seriesAutomation.releasesCheckedAt"))
            .end(),
        }),
      })),
    )
    .returning(flags)
    .executeTakeFirstOrThrow()
}

export function getEnabledSeriesAutomation() {
  return db
    .selectFrom("seriesAutomation")
    .innerJoin("user", "user.id", "seriesAutomation.userId")
    .innerJoin(
      "userPermission",
      "userPermission.uuid",
      "user.userPermissionUuid",
    )
    .where("userPermission.bookRead", "=", true)
    .where((eb) =>
      eb.or([
        eb("seriesAutomation.keepNextReady", "=", true),
        eb("seriesAutomation.getNewReleases", "=", true),
      ]),
    )
    .selectAll("seriesAutomation")
    .execute()
}

export async function markSeriesReleasesChecked(
  userId: UUID,
  seriesUuid: UUID,
  previous: Date,
  checkedAt: Date,
) {
  await db
    .updateTable("seriesAutomation")
    .set({ releasesCheckedAt: checkedAt })
    .where("userId", "=", userId)
    .where("seriesUuid", "=", seriesUuid)
    .where("getNewReleases", "=", true)
    .where("releasesCheckedAt", "=", previous)
    .execute()
}

/** Reading status and both generations of synced progress are durable signals. */
export function getStartedSeriesBooks(userId: UUID, seriesUuid: UUID) {
  return db
    .selectFrom("bookToSeries")
    .select("bookToSeries.bookUuid")
    .where("bookToSeries.seriesUuid", "=", seriesUuid)
    .where((eb) => bookVisibleTo(eb, "bookToSeries.bookUuid", userId))
    .where((eb) =>
      eb.or([
        eb.exists(
          eb
            .selectFrom("bookToStatus")
            .innerJoin("status", "status.uuid", "bookToStatus.statusUuid")
            .select("bookToStatus.uuid")
            .whereRef("bookToStatus.bookUuid", "=", "bookToSeries.bookUuid")
            .where("bookToStatus.userId", "=", userId)
            .where("status.name", "=", STATUS_READING),
        ),
        eb.exists(
          eb
            .selectFrom("progression")
            .select("progression.uuid")
            .whereRef("progression.bookUuid", "=", "bookToSeries.bookUuid")
            .where("progression.userId", "=", userId)
            .where("progression.progression", ">", 0),
        ),
        eb.exists(
          eb
            .selectFrom("position")
            .select("position.uuid")
            .whereRef("position.bookUuid", "=", "bookToSeries.bookUuid")
            .where("position.userId", "=", userId)
            .where(
              sql<number>`json_extract(${sql.ref("position.locator")}, '$.locations.totalProgression')`,
              ">",
              0,
            ),
        ),
      ]),
    )
    .execute()
}

export async function getRecentSeriesOptOuts(userId: UUID, since: string) {
  const [dismissed, turnedDown] = await Promise.all([
    db
      .selectFrom("bookRequest")
      .select(["bookRequest.input", "bookRequest.chosenWork"])
      .where("bookRequest.userId", "=", userId)
      .where("bookRequest.closedAt", ">=", since)
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom("bookRequestEvent")
            .select("bookRequestEvent.uuid")
            .whereRef("bookRequestEvent.requestUuid", "=", "bookRequest.uuid")
            .where("bookRequestEvent.kind", "=", "dismissed"),
        ),
      )
      .execute(),
    db
      .selectFrom("recommendation")
      .select("work")
      .where("userId", "=", userId)
      .where("state", "in", ["not_for_me", "not_now"])
      .where("stateAt", ">=", since)
      .execute(),
  ])
  return { dismissed, turnedDown }
}
