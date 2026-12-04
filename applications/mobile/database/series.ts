import { type Insertable, type Selectable, type Updateable } from "kysely"

import { type SeriesSummary } from "@storyteller/web/src/catalog/seriesSummaryTypes"
import { type Series as ServerSeries } from "@storyteller/web/src/database/series"

import { type UUID } from "@/uuid"

import { type ReaderAccount } from "./accounts"
import { db } from "./db"
import { type DB } from "./schema"

export type Series = Selectable<DB["series"]>
export type NewSeries = Insertable<DB["series"]>
export type SeriesUpdate = Updateable<DB["series"]>

export async function updateSeriesFromServer(serverSeries: ServerSeries) {
  await db.transaction().execute(async (tr) => {
    const existing = await db
      .selectFrom("series")
      .select("uuid")
      .where("uuid", "=", serverSeries.uuid)
      .execute()

    if (existing) {
      await tr
        .updateTable("series")
        .set({
          name: serverSeries.name,
        })
        .where("uuid", "=", serverSeries.uuid)
        .execute()
    }
  })
}

export async function getSeries(uuid: UUID) {
  return await db
    .selectFrom("series")
    .selectAll()
    .where("uuid", "=", uuid)
    .executeTakeFirstOrThrow()
}

export type AccountSeriesSummaries = {
  serverUuid: UUID
  seriesSummaries: SeriesSummary[] | null
}

/** Only the signed-in account's copy map may be read for a server. */
export async function listSeriesSummaries(): Promise<AccountSeriesSummaries[]> {
  return db
    .selectFrom("serverAccount")
    .innerJoin("server", (join) =>
      join
        .onRef("server.uuid", "=", "serverAccount.serverUuid")
        .onRef("server.username", "=", "serverAccount.username"),
    )
    .select(["serverAccount.serverUuid", "serverAccount.seriesSummaries"])
    .where("serverAccount.seriesSummaries", "is not", null)
    .execute()
}

export async function storeSeriesSummaries(
  { serverUuid, username }: ReaderAccount,
  summaries: SeriesSummary[],
) {
  await db
    .updateTable("serverAccount")
    .set({ seriesSummaries: JSON.stringify(summaries) })
    .where("serverUuid", "=", serverUuid)
    .where("username", "=", username)
    .execute()
}
