import { logger } from "@/logging"

import { type AcquisitionAdapter, AdapterError } from "./adapter"
import { UNLISTED_PACK } from "./matching"
import { annotateRelease } from "./ranking"
import { type ChosenWork, type Release, type RequestFormat } from "./types"

/** Packs opened per search: each costs the source a details lookup. */
export const MAX_PACK_INSPECTIONS = 3
/** A torrent's files never change; seeders do, so only the files are kept. */
const LISTING_TTL_MS = 24 * 60 * 60 * 1000
/** A pack that could not be opened is tried again after this. */
const FAILED_TTL_MS = 10 * 60 * 1000
const MAX_ENTRIES = 500

type Listing = Pick<Release, "files" | "infohash" | "size"> & {
  fileTypes: Release["facts"]["fileTypes"]
}

type Entry = { expires: number; listing: Promise<Listing | null> }

/**
 * File lists of packs the search returned without one, read through the
 * adapter's inspect so the book inside can be found rather than the whole
 * pack ruled out. Bounded per search and cached by release.
 */
export class PackFileLists {
  private readonly entries = new Map<string, Entry>()

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * The releases with file lists filled in for packs that would otherwise be
   * excluded only because their files are unknown. Opens at most
   * `MAX_PACK_INSPECTIONS` packs not already cached, most shared first; a
   * pack that cannot be opened is marked, as the book may still be inside.
   */
  async open(
    releases: Release[],
    work: ChosenWork,
    adapter: AcquisitionAdapter,
    canConvert: boolean,
  ): Promise<Release[]> {
    const unlisted = releases
      .filter(
        (release) =>
          !release.files &&
          release.seeders > 0 &&
          annotateRelease(release, work, canConvert).excluded === UNLISTED_PACK,
      )
      .toSorted((a, b) => b.seeders - a.seeders)
    let budget = MAX_PACK_INSPECTIONS
    const listings = new Map<Release, Promise<Listing | null>>()
    for (const release of unlisted) {
      const cached = this.cached(release)
      if (cached) listings.set(release, cached)
      else if (budget > 0) {
        budget--
        listings.set(release, this.inspect(release, adapter))
      }
    }
    if (!listings.size) return releases
    const opened = new Map<Release, Listing>()
    await Promise.all(
      [...listings].map(async ([release, listing]) => {
        const found = await listing
        if (found) opened.set(release, found)
      }),
    )
    return releases.map((release) => {
      const listing = opened.get(release)
      if (!listing)
        return listings.has(release) ? { ...release, unopened: true } : release
      const { fileTypes, ...files } = listing
      return { ...release, ...files, facts: { ...release.facts, fileTypes } }
    })
  }

  private key(release: Release): string {
    return `${release.source}\u0000${release.kind}\u0000${release.id}`
  }

  private cached(release: Release): Promise<Listing | null> | null {
    const key = this.key(release)
    const entry = this.entries.get(key)
    if (!entry) return null
    if (entry.expires > this.now()) return entry.listing
    this.entries.delete(key)
    return null
  }

  private inspect(
    release: Release,
    adapter: AcquisitionAdapter,
  ): Promise<Listing | null> {
    const key = this.key(release)
    // until it answers, the entry stands for the lookup in flight
    const entry: Entry = {
      expires: Number.POSITIVE_INFINITY,
      listing: adapter.inspect(release).then(
        (inspected): Listing | null => {
          entry.expires = this.now() + LISTING_TTL_MS
          if (
            inspected.id !== release.id ||
            inspected.kind !== release.kind ||
            !inspected.files
          ) {
            return null
          }
          return {
            files: inspected.files,
            infohash: inspected.infohash ?? release.infohash,
            size: inspected.size ?? release.size,
            fileTypes: inspected.facts.fileTypes,
          }
        },
        (error: unknown) => {
          if (error instanceof AdapterError && error.sourceBlocked) {
            if (this.entries.get(key) === entry) this.entries.delete(key)
            throw error
          }
          entry.expires = this.now() + FAILED_TTL_MS
          logger.warn({
            msg: "Could not read the files of a pack",
            release: release.id,
            error: error instanceof Error ? error.message : String(error),
          })
          return null
        },
      ),
    }
    this.entries.delete(key)
    this.entries.set(key, entry)
    // the oldest go first once the cache is full
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= MAX_ENTRIES) break
      this.entries.delete(oldest)
    }
    return entry.listing
  }
}

declare global {
  // Survives Next.js loading this module more than once.
  // eslint-disable-next-line no-var
  var packFileLists: PackFileLists | undefined
}

/**
 * Every release of the work in one format, with the files of packs the
 * search left unlisted read where the budget allows.
 */
export async function searchReleases(
  adapter: AcquisitionAdapter,
  work: ChosenWork,
  kind: RequestFormat,
  {
    canConvert,
    packs = (globalThis.packFileLists ??= new PackFileLists()),
  }: { canConvert: boolean; packs?: PackFileLists },
): Promise<Release[]> {
  return packs.open(await adapter.search(work, kind), work, adapter, canConvert)
}
