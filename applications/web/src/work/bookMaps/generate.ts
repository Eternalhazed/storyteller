import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { DECIDER_MODELS } from "@/decider/client"
import { logger } from "@/logging"
import {
  BOOK_MAP_ENHANCER,
  BOOK_MAP_GENERATOR_VERSION,
  type BookMaps,
  BookMapsSchemaV2,
  wantsBookMapEnhancer,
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

export type BookMapUpgrade = { directory: string; key: string }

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
    if (key && useModel && wantsBookMapEnhancer({ width, height })) {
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

/** Redraws, in a copy of a published book, the maps the image model hasn't drawn
 * yet. Skips a map the provider rejects; stops when it refuses everything (key,
 * credit, rate limit, outage) and keeps whatever it already improved. */
export async function upgradeBookMaps({ directory, key }: BookMapUpgrade) {
  const path = join(directory, "maps.json")
  const manifest = BookMapsSchemaV2.parse(
    JSON.parse(await readFile(path, "utf8")),
  )
  let changed = false
  let blocked = false
  for (const map of manifest.maps) {
    if (!wantsBookMapEnhancer(map)) continue
    try {
      const jpeg = await enhanceMapWithModel(
        await readFile(join(directory, map.original)),
        key,
      )
      map.enhanced = `${map.id}-enhanced.jpg`
      map.enhancer = BOOK_MAP_ENHANCER
      await writeFile(join(directory, map.enhanced), jpeg)
      changed = true
    } catch (err) {
      logger.warn({
        msg: "Could not enhance book map with the image model",
        err,
        id: map.id,
      })
      if (!blocksEveryMap(err)) continue
      blocked = true
      break
    }
  }
  if (changed) await writeFile(path, JSON.stringify(manifest))
  return { changed, blocked }
}
