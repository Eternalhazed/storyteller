import { db } from "@/database/connection"

const DAY = 86_400_000
export const cacheTtl = {
  work: 30 * DAY,
  similar: 30 * DAY,
  search: 7 * DAY,
  author: 7 * DAY,
  series: DAY,
  /** Reddit threads readers answered; public data only. */
  reddit: 7 * DAY,
  /** Reddit communities found for a genre, and each listed one's activity. */
  communities: 30 * DAY,
}

// Stay below SQLite's parameter limit, including the three binds per write.
const SQL_BATCH = 250

type CacheValue<T> = { data: T | null }

/**
 * What the cache holds for `ids` within `ttl`, and the ids to load again:
 * never cached, expired, or remembered as missing for over a day.
 */
export async function readCached<T>(
  ids: string[],
  prefix: string,
  ttl: number,
): Promise<{ found: Map<string, T>; missing: string[] }> {
  const found = new Map<string, T>()
  const missing: string[] = []
  const unique = [...new Set(ids)]
  const now = Date.now()

  for (let offset = 0; offset < unique.length; offset += SQL_BATCH) {
    const batch = unique.slice(offset, offset + SQL_BATCH)
    const rows = await db
      .selectFrom("catalogCache")
      .selectAll()
      .where(
        "key",
        "in",
        batch.map((id) => prefix + id),
      )
      .where("fetchedAt", ">", now - ttl)
      .execute()
    const byKey = new Map(rows.map((row) => [row.key, row]))
    for (const id of batch) {
      const row = byKey.get(prefix + id)
      if (!row) {
        missing.push(id)
        continue
      }
      const { data } = row.value as CacheValue<T>
      if (data !== null) found.set(id, data)
      else if (row.fetchedAt <= now - DAY) missing.push(id)
    }
  }
  return { found, missing }
}

/** Remember `loaded` for `ids`; an id it lacks is remembered as missing. */
export async function storeCached<T>(
  ids: string[],
  prefix: string,
  loaded: Map<string, T>,
): Promise<void> {
  const fetchedAt = Date.now()
  for (let offset = 0; offset < ids.length; offset += SQL_BATCH) {
    const rows = ids.slice(offset, offset + SQL_BATCH).map((id) => ({
      key: prefix + id,
      value: JSON.stringify({ data: loaded.get(id) ?? null }),
      fetchedAt,
    }))
    await db
      .insertInto("catalogCache")
      .values(rows)
      .onConflict((oc) =>
        oc.column("key").doUpdateSet((eb) => ({
          value: eb.ref("excluded.value"),
          fetchedAt: eb.ref("excluded.fetchedAt"),
        })),
      )
      .execute()
  }
}

export async function cachedMany<T>(
  ids: string[],
  prefix: string,
  ttl: number,
  load: (missing: string[]) => Promise<Map<string, T>>,
): Promise<Map<string, T>> {
  const { found, missing } = await readCached<T>(ids, prefix, ttl)
  if (!missing.length) return found
  const loaded = await load(missing)
  await storeCached(missing, prefix, loaded)
  for (const id of missing) {
    const data = loaded.get(id)
    if (data !== undefined && data !== null) found.set(id, data)
  }
  return found
}

export async function cachedList<T>(
  id: string,
  prefix: string,
  ttl: number,
  load: () => Promise<T[]>,
): Promise<T[]> {
  const cached = await cachedMany([id], prefix, ttl, async () => {
    const data = await load()
    return data.length ? new Map([[id, data]]) : new Map<string, T[]>()
  })
  return cached.get(id) ?? []
}
