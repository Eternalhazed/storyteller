import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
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
} from "@/schemas/v2/bookMaps"
import type { UUID } from "@/uuid"

import type { BookMapTask, BookMapUpgrade } from "./generate"

declare global {
  var bookMapPool: Piscina | undefined
  var bookMapTail: Promise<void> | undefined
  var bookMapSweep: boolean | undefined
}

async function readOptional(path: string) {
  try {
    return await readFile(path, "utf8")
  } catch (err) {
    if (isMissing(err)) return null
    throw err
  }
}

function current(uuid: UUID, data: string | null, key: boolean) {
  if (data === null) return false
  // Published images may have been replaced by hand without changing the
  // enhancer tag. Never rediscover or pay to redraw a populated edition.
  try {
    const manifest = BookMapsSchemaV2.parse(JSON.parse(data))
    if (manifest.maps.some((map) => map.restoreOriginalInk)) return "upgrade"
    if (manifest.maps.length) return "current"
    if (
      manifest.generator.version !== BOOK_MAP_GENERATOR_VERSION ||
      (key &&
        !DECIDER_MODELS.some((model) => manifest.generator.decider === model))
    )
      return false
  } catch (err) {
    logger.warn({
      msg: "Leaving unreadable book map manifest untouched",
      uuid,
      err,
    })
    return "invalid"
  }
  return "current"
}

async function entries(directory: string) {
  try {
    return await readdir(directory)
  } catch (err) {
    if (isMissing(err)) return []
    throw err
  }
}

// A rollback directory may be the only copy of an edition, regardless of age.
let recoveryNeeded = true
async function recoverInterrupted() {
  await mapStorage.lock.lock()
  try {
    const names = await entries(BOOK_MAPS_DIR)
    const live = new Set(names)
    for (const name of names) {
      const match = /^([^.]+)\.tmp-[^.]+(\.previous)?$/.exec(name)
      if (!match) continue
      const uuid = match[1] as UUID
      if (!match[2] && mapStorage.pending.has(uuid)) continue
      const path = join(BOOK_MAPS_DIR, name)
      const info = await lstat(path)
      if (!info.isDirectory()) continue
      if (match[2]) {
        if (live.has(uuid)) {
          // Never resurrect a superseded edition after a later book replacement.
          const retained = `${path}.retained`
          await rename(path, retained)
          logger.warn({ msg: "Retained superseded map backup", uuid, retained })
        } else {
          await rename(path, join(BOOK_MAPS_DIR, uuid))
          live.add(uuid)
        }
      } else if (Date.now() - info.mtimeMs > 60 * 60_000) {
        await rm(path, { recursive: true, force: true })
      }
    }
    recoveryNeeded = false
  } finally {
    mapStorage.lock.unlock()
  }
}

// Include unselected artwork, backups and custom files, not just maps.json.
async function fingerprint(directory: string) {
  const hash = createHash("sha256")
  for (const name of (await readdir(directory, { recursive: true })).sort()) {
    const path = join(directory, name)
    const info = await lstat(path)
    hash.update(JSON.stringify([name, info.isDirectory() ? null : info.size]))
    if (info.isDirectory()) continue
    if (!info.isFile()) throw new Error("Unexpected map file type")
    for await (const chunk of createReadStream(path))
      hash.update(chunk as Buffer)
  }
  return hash.digest("hex")
}

async function generate(uuid: UUID, valid: () => boolean) {
  if (recoveryNeeded) await recoverInterrupted()
  const destination = join(BOOK_MAPS_DIR, uuid)
  const key = await getDeciderKey()
  const published = await readOptional(join(destination, "maps.json"))
  const state = current(uuid, published, !!key)
  if (!valid() || state === "current" || state === "invalid") return
  // A manual install may still have an empty manifest, or none at all.
  if (
    !state &&
    (await entries(destination)).some(
      (name) => published === null || name !== "maps.json",
    )
  )
    return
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
  let snapshot: string | undefined
  try {
    if (state === "upgrade") {
      await mapStorage.lock.lock()
      try {
        await cp(destination, directory, {
          recursive: true,
          filter: async (file) => {
            if ((await lstat(file)).isSymbolicLink())
              throw new Error("Cannot restore symlinked map files")
            return true
          },
        })
      } finally {
        mapStorage.lock.unlock()
      }
      if ((await readOptional(join(directory, "maps.json"))) !== published)
        return
      snapshot = await fingerprint(directory)
      await pool.run({ directory } satisfies BookMapUpgrade, {
        name: "upgradeBookMaps",
      })
    } else {
      await pool.run({ epubPath, directory, key } satisfies BookMapTask, {
        name: "generateBookMaps",
      })
    }
    await mapStorage.lock.lock()
    try {
      if (!valid()) return
      if (published === null) {
        // A rename cannot replace a non-empty directory installed mid-job.
        await rename(directory, destination)
        return
      }
      // Move first so a manual install cannot slip between the check and swap.
      await rename(destination, previous)
      try {
        const unchanged = snapshot
          ? (await fingerprint(previous)) === snapshot
          : (await readOptional(join(previous, "maps.json"))) === published &&
            (await readdir(previous)).length === 1
        if (!unchanged) throw new Error("Book maps changed during processing")
        await rename(directory, destination)
      } catch (err) {
        recoveryNeeded = true
        await rename(previous, destination)
        throw err
      }
      await rm(previous, { recursive: true, force: true })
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
    await recoverInterrupted()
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
      const path = join(BOOK_MAPS_DIR, bookUuid, "maps.json")
      const state = current(bookUuid, await readOptional(path), useDecider)
      if (state === "current") continue
      if (state !== "invalid") await enqueueBookMaps(bookUuid)
      if (
        state === "invalid" ||
        current(bookUuid, await readOptional(path), useDecider) !== "current"
      )
        complete = false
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
