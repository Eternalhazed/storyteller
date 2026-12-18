import z from "zod"

import { uuidv4 } from "@/schemas/uuid"

export const BOOK_MAP_GENERATOR_VERSION = 1
export const BOOK_MAP_ENHANCER = "meta/muse-image-2"
export const BOOK_MAP_FILENAME =
  /^[0-9]{1,2}-(original|enhanced)\.(jpg|png|webp|gif)$/

export const BookMapParamsSchemaV2 = z.object({
  bookId: uuidv4,
  file: z.string().regex(BOOK_MAP_FILENAME),
})

export const BookMapsSchemaV2 = z.object({
  schemaVersion: z.literal(1),
  generator: z.object({
    version: z.int(),
    decider: z.string().nullable().optional(),
  }),
  maps: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        width: z.int().positive(),
        height: z.int().positive(),
        original: z.string().regex(BOOK_MAP_FILENAME),
        enhanced: z.string().regex(BOOK_MAP_FILENAME).nullable(),
        /** The source of the artwork, or "local" for on-server sharpening. */
        enhancer: z.string().optional(),
        /** One-shot request to restore printed details from the saved original. */
        restoreOriginalInk: z.boolean().optional(),
      }),
    )
    .max(64),
})

export type BookMaps = z.infer<typeof BookMapsSchemaV2>
