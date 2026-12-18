import { constants, copyFile, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

import sharp from "sharp"

import { DECIDER_MODELS } from "@/decider/client"
import { logger } from "@/logging"
import {
  BOOK_MAP_ENHANCER,
  BOOK_MAP_GENERATOR_VERSION,
  type BookMaps,
  BookMapsSchemaV2,
} from "@/schemas/v2/bookMaps"

import { entrySizes, openBook } from "./archive"
import { mapProbability } from "./classifier"
import { discoverMaps } from "./discovery"
import {
  blocksEveryMap,
  enhanceMap,
  enhanceMapWithModel,
  originalImage,
} from "./images"

export type BookMapTask = {
  epubPath: string
  directory: string
  key: string | null
}

export type BookMapUpgrade = { directory: string }

/** Only the caller publishes this temporary directory, after checking for replacement. */
export async function generateBookMaps({
  epubPath,
  directory,
  key,
}: BookMapTask) {
  const sizes = await entrySizes(epubPath)
  using epub = await openBook(epubPath)
  const manifest: BookMaps = {
    schemaVersion: 1,
    generator: {
      version: BOOK_MAP_GENERATOR_VERSION,
      decider: key ? DECIDER_MODELS[0] : null,
    },
    maps: [],
  }
  const classify = key
    ? async (image: Uint8Array) => {
        const { model, probability } = await mapProbability(image, key)
        // Record any use of paid fallback, even if a later image succeeded on free.
        if (model !== DECIDER_MODELS[0]) manifest.generator.decider = model
        return probability
      }
    : undefined
  // A key, credit or service failure means the rest of this book won't fare better.
  let useModel = !!key
  for (const candidate of await discoverMaps(epub, sizes, classify)) {
    const id = String(manifest.maps.length + 1)
    const { width, height, bytes, extension } = await originalImage(
      await candidate.read(),
      candidate.bounds,
    )
    const original = `${id}-original.${extension}`
    await writeFile(join(directory, original), bytes)
    let enhancer = "local"
    let jpeg: Buffer | null = null
    // Reserve paid artwork for small maps on first discovery.
    if (key && useModel && Math.max(width, height) <= 1200) {
      jpeg = await enhanceMapWithModel(bytes, key).catch((err: unknown) => {
        logger.warn({
          msg: "Could not enhance book map with the image model",
          err,
          id,
        })
        if (blocksEveryMap(err)) useModel = false
        return null
      })
      if (jpeg) enhancer = BOOK_MAP_ENHANCER
    }
    jpeg ??= await enhanceMap(bytes).catch((err: unknown) => {
      logger.warn({ msg: "Could not enhance book map", err, id })
      return null
    })
    const enhanced = jpeg ? `${id}-enhanced.jpg` : null
    if (enhanced && jpeg) await writeFile(join(directory, enhanced), jpeg)
    manifest.maps.push({
      id,
      title: candidate.title,
      width,
      height,
      original,
      enhanced,
      ...(enhanced ? { enhancer } : {}),
    })
  }
  await writeFile(join(directory, "maps.json"), JSON.stringify(manifest))
}

/** Restore only explicitly selected maps in a staged copy, without a provider.
 * Preserve the previous artwork outside the set of downloadable filenames. */
export async function upgradeBookMaps({ directory }: BookMapUpgrade) {
  const path = join(directory, "maps.json")
  // Validate but keep the original objects, including custom edition metadata.
  const manifest = JSON.parse(await readFile(path, "utf8")) as BookMaps
  BookMapsSchemaV2.parse(manifest)
  for (const map of manifest.maps) {
    if (!map.restoreOriginalInk) continue
    if (
      !/^\d{1,2}$/.test(map.id) ||
      !map.original.startsWith(`${map.id}-original.`) ||
      (map.enhanced && map.enhanced !== `${map.id}-enhanced.jpg`)
    )
      throw new Error("Unexpected map filenames")

    const target = join(directory, `${map.id}-enhanced.jpg`)
    if (map.enhanced)
      await copyFile(target, `${target}.bak`, constants.COPYFILE_EXCL)
    const jpeg = await enhanceMap(
      await readFile(join(directory, map.original)),
      map.enhanced
        ? sharp(`${target}.bak`, { limitInputPixels: 32_000_000 })
        : undefined,
    )
    await writeFile(target, jpeg, { flag: map.enhanced ? "w" : "wx" })
    if (!map.enhanced) {
      map.enhanced = `${map.id}-enhanced.jpg`
      map.enhancer = "local"
    }
    delete map.restoreOriginalInk
  }
  await writeFile(path, JSON.stringify(manifest))
}
