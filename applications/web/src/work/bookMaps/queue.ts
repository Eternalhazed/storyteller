import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises"
import { join } from "node:path"
import { cwd } from "node:process"

import Piscina from "piscina"

import { BOOK_MAPS_DIR, isMissing, mapStorage } from "@/assets/bookMaps"
import { getBook } from "@/database/books"
import { db } from "@/database/connection"
import { DECIDER_MODELS, getDeciderKey } from "@/decider/client"
import { env } from "@/env"
import { logger } from "@/logging"
import {
  BOOK_MAP_ENHANCER,
  BOOK_MAP_GENERATOR_VERSION,
  BookMapsSchemaV2,
  wantsBookMapEnhancer,
} from "@/schemas/v2/bookMaps"
import type { UUID } from "@/uuid"

import type { BookMapTask, BookMapUpgrade } from "./generate"

declare global {
  var bookMapPool: Piscina | undefined
  var bookMapTail: Promise<void> | undefined
  var bookMapSweep: boolean | undefined
  var bookMapEnhancerRetryAt: number | undefined
}

// After a refusal (usually spent credit), wait for a later sweep instead of trying every book.
const ENHANCER_BACKOFF = 50 * 60_000

async function readOptional(path: string) {
  try {
    return await readFile(path, "utf8")
  } catch (err) {
    if (isMissing(err)) return null
    throw err
  }
}

/** "upgrade": discovery is current, but the image model can still redraw some maps. */
async function current(
  directory: string,
  key: boolean,
): Promise<"current" | "upgrade" | false> {
  const data = await readOptional(join(directory, "maps.json"))
  if (!data) return false
  try {
    const manifest = BookMapsSchemaV2.safeParse(JSON.parse(data)).data
    if (
      manifest?.generator.version !== BOOK_MAP_GENERATOR_VERSION ||
      (key &&
        !DECIDER_MODELS.some((model) => manifest.generator.decider === model))
    )
      return false
    return key &&
      Date.now() >= (globalThis.bookMapEnhancerRetryAt ?? 0) &&
      manifest.maps.some(wantsBookMapEnhancer)
      ? "upgrade"
      : "current"
  } catch (err) {
    if (err instanceof SyntaxError) return false
    throw err
  }
}

async function generate(uuid: UUID, valid: () => boolean) {
  const destination = join(BOOK_MAPS_DIR, uuid)
  const key = await getDeciderKey()
  const state = await current(destination, !!key)
  if (!valid() || state === "current") return
  const book = await getBook(uuid)
  const epubPath =
    book?.ebook?.filepath && !book.ebook.missing
      ? book.ebook.filepath
      : !book?.readaloud?.missing && book?.readaloud?.filepath
  if (!epubPath || !valid()) return
  if (!globalThis.bookMapPool) {
    globalThis.bookMapPool = new Piscina({
      filename: join(cwd(), "work-dist", env.STORYTELLER_WORKER),
      minThreads: 0,
      maxThreads: 1,
      idleTimeout: 30_000,
      ...(env.NODE_ENV === "development" && {
        env: {
          ...process.env,
          NODE_OPTIONS:
            "--conditions=@storyteller-node --disable-warning=ExperimentalWarning --experimental-transform-types",
        },
      }),
    })
    // A worker that fails to load must fail its task, not take the server down.
    globalThis.bookMapPool.on("error", (err: unknown) => {
      logger.error({ msg: "Book map worker failed", err })
    })
  }
  const pool = globalThis.bookMapPool
  await mkdir(BOOK_MAPS_DIR, { recursive: true })
  const directory = await mkdtemp(`${destination}.tmp-`)
  const previous = `${directory}.previous`
  try {
    if (state === "upgrade" && key) {
      await mapStorage.lock.lock()
      try {
        await cp(destination, directory, { recursive: true })
      } finally {
        mapStorage.lock.unlock()
      }
      const { changed, blocked } = (await pool.run(
        { directory, key } satisfies BookMapUpgrade,
        { name: "upgradeBookMaps" },
      )) as { changed: boolean; blocked: boolean }
      if (blocked)
        globalThis.bookMapEnhancerRetryAt = Date.now() + ENHANCER_BACKOFF
      if (!changed) return
    } else {
      await pool.run({ epubPath, directory, key } satisfies BookMapTask, {
        name: "generateBookMaps",
      })
    }
    await mapStorage.lock.lock()
    try {
      if (!valid()) return
      let replacing = false
      try {
        await rename(destination, previous)
        replacing = true
      } catch (err) {
        if (!isMissing(err)) throw err
      }
      try {
        await rename(directory, destination)
      } catch (err) {
        if (replacing) await rename(previous, destination)
        throw err
      }
      if (replacing) await rm(previous, { recursive: true, force: true })
    } finally {
      mapStorage.lock.unlock()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/** One book at a time; imports never wait for a worker or an earlier book. */
export function enqueueBookMaps(uuid: UUID): Promise<void> {
  const pending = mapStorage.pending.get(uuid)
  if (pending) return pending
  const valid = (): boolean => mapStorage.pending.get(uuid) === task
  const task: Promise<void> = (globalThis.bookMapTail ?? Promise.resolve())
    .then(() => generate(uuid, valid))
    .catch((err: unknown) => {
      logger.warn({ msg: "Could not generate book maps", uuid, err })
    })
    .finally(() => {
      if (valid()) mapStorage.pending.delete(uuid)
    })
  mapStorage.pending.set(uuid, task)
  globalThis.bookMapTail = task
  return task
}

export async function backfillBookMaps(sweep = false) {
  if (globalThis.bookMapSweep) return
  globalThis.bookMapSweep = true
  const marker = join(BOOK_MAPS_DIR, "backfill-version")
  try {
    // A crash skips generate()'s cleanup. Old enough work folders can't belong to a live run.
    for (const entry of await readdir(BOOK_MAPS_DIR).catch(() => [])) {
      if (!entry.includes(".tmp-")) continue
      const path = join(BOOK_MAPS_DIR, entry)
      const { mtimeMs } = await stat(path)
      if (Date.now() - mtimeMs > 60 * 60_000)
        await rm(path, { recursive: true, force: true })
    }
    const useDecider = !!(await getDeciderKey())
    const stamp = useDecider
      ? `${BOOK_MAP_GENERATOR_VERSION}:${DECIDER_MODELS[0]}:${BOOK_MAP_ENHANCER}`
      : String(BOOK_MAP_GENERATOR_VERSION)
    if (!sweep && (await readOptional(marker))?.trim() === stamp) return
    const books = await db
      .selectFrom("ebook")
      .select("bookUuid")
      .where("missing", "=", false)
      .union(
        db
          .selectFrom("readaloud")
          .select("bookUuid")
          .where("missing", "=", false)
          .where("filepath", "is not", null),
      )
      .execute()
    // The queue isn't persistent. Mark only after the pass finishes so an
    // interrupted startup resumes, and allow fresh imports between books.
    let complete = true
    for (const { bookUuid } of books) {
      const directory = join(BOOK_MAPS_DIR, bookUuid)
      if ((await current(directory, useDecider)) === "current") continue
      await enqueueBookMaps(bookUuid)
      if ((await current(directory, useDecider)) !== "current") complete = false
    }
    if (!complete) {
      await rm(marker, { force: true })
      return
    }
    await mkdir(BOOK_MAPS_DIR, { recursive: true })
    await writeFile(marker, `${stamp}\n`)
  } catch (err) {
    logger.warn({ msg: "Could not backfill book maps", err })
  } finally {
    globalThis.bookMapSweep = false
  }
}
