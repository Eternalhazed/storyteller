import { writeFile } from "node:fs/promises"
import { join } from "node:path"

import { DECIDER_MODELS } from "@/decider/client"
import { logger } from "@/logging"
import {
  BOOK_MAP_GENERATOR_VERSION,
  type BookMaps,
} from "@/schemas/v2/bookMaps"

import { entrySizes, openBook } from "./archive"
import { mapProbability } from "./classifier"
import { discoverMaps } from "./discovery"
import { enhanceMap, originalImage } from "./images"

export type BookMapTask = {
  epubPath: string
  directory: string
  key: string | null
}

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
  for (const candidate of await discoverMaps(epub, sizes, classify)) {
    const id = String(manifest.maps.length + 1)
    const { width, height, bytes, extension } = await originalImage(
      await candidate.read(),
      candidate.bounds,
    )
    const original = `${id}-original.${extension}`
    await writeFile(join(directory, original), bytes)
    const jpeg = await enhanceMap(bytes).catch((err: unknown) => {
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
    })
  }
  await writeFile(join(directory, "maps.json"), JSON.stringify(manifest))
}
