import sharp from "sharp"

import { decide, type DeciderQuestion } from "@/decider/client"

const QUESTION = {
  type: "noul",
  instructions:
    "Is this image a map? Count geographic maps, nautical charts, city or street plans, battle maps, and floor plans of buildings.",
  criteria: {
    true: "A map, chart of a coastline, street plan, battle map or floor plan",
    false:
      "A photo, portrait, illustration, diagram, graph or data chart, decoration, page of text, or cover",
  },
} satisfies DeciderQuestion

export async function mapProbability(image: Uint8Array, key: string) {
  const jpeg = await sharp(image, { limitInputPixels: 32768 ** 2 })
    .flatten({ background: "white" })
    .resize(768, 768, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer()
  const url = `data:image/jpeg;base64,${jpeg.toString("base64")}`
  const result = await decide(
    key,
    [{ type: "image_url", image_url: { url } }],
    { map: QUESTION },
  )
  const map = result?.answers["map"]
  if (!result || map?.type !== "noul")
    throw new Error("Map decider unavailable")
  return { model: result.model, probability: map.noul }
}
