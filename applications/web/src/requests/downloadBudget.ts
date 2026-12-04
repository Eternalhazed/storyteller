import { AsyncMutex } from "@esfx/async-mutex"

import { countRequestDownloads } from "@/database/bookRequests"
import { db } from "@/database/connection"

/** New torrents the household may add for requests in a day. */
export const HOUSEHOLD_DAILY_DOWNLOADS = 10
const DAY_MS = 24 * 60 * 60_000

declare global {
  // Route handlers and instrumentation can load separate copies of this module.
  // eslint-disable-next-line no-var
  var bookRequestDownloadReservation: AsyncMutex | undefined
}

// Keep the budget check and its write in the same critical section.
export const downloadReservation =
  (globalThis.bookRequestDownloadReservation ??= new AsyncMutex())

/** Return today's count if the whole set of new torrents will not fit, otherwise null. */
export async function downloadsOverLimit(
  hashes: string[],
  now: number,
): Promise<number | null> {
  if (!hashes.length) return null
  const needed = new Set(hashes)
  const rows = await db
    .selectFrom("bookRequest")
    .select([
      "ebookInfohash",
      "ebookAddedAt",
      "ebookStatus",
      "audioInfohash",
      "audioAddedAt",
      "audioStatus",
      "closedAt",
    ])
    .where((eb) =>
      eb.or([
        eb("ebookInfohash", "in", hashes),
        eb("audioInfohash", "in", hashes),
      ]),
    )
    .execute()
  for (const request of rows) {
    for (const format of ["ebook", "audio"] as const) {
      const hash = request[`${format}Infohash`]
      if (
        hash &&
        (request[`${format}AddedAt`] !== null ||
          (request.closedAt === null &&
            request[`${format}Status`] === "downloading"))
      ) {
        needed.delete(hash)
      }
    }
  }
  if (needed.size) {
    const displaced = await db
      .selectFrom("bookRequestDownload")
      .select("infohash")
      .where("infohash", "in", [...needed])
      .distinct()
      .execute()
    for (const { infohash } of displaced) needed.delete(infohash)
  }
  if (!needed.size) return null
  const used = await countRequestDownloads(now - DAY_MS)
  return used + needed.size > HOUSEHOLD_DAILY_DOWNLOADS ? used : null
}
