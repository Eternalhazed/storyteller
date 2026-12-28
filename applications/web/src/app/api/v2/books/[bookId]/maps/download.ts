import { open, readFile } from "node:fs/promises"
import { extname, join } from "node:path"

import { BOOK_MAPS_DIR, isMissing, mapStorage } from "@/assets/bookMaps"
import { getBook } from "@/database/books"
import { BOOK_MAP_FILENAME, BookMapsSchemaV2 } from "@/schemas/v2/bookMaps"
import { respondWithFile } from "@/utils/streamPartialFile"
import type { UUID } from "@/uuid"

export async function downloadMap(
  request: Request,
  userId: UUID,
  bookId: string,
  file?: string,
) {
  const book = await getBook(bookId as UUID, userId)
  const missing = () =>
    Response.json(
      { message: `No map data for book ${bookId}` },
      { status: 404 },
    )
  if (!book || (file !== undefined && !BOOK_MAP_FILENAME.test(file)))
    return missing()
  const directory = join(BOOK_MAPS_DIR, book.uuid)
  // Check membership and pin an open file in the same generation. Don't hold
  // the publication lock while streaming a large image to a slow client.
  await mapStorage.lock.lock()
  try {
    if (file) {
      const manifest = BookMapsSchemaV2.safeParse(
        JSON.parse(await readFile(join(directory, "maps.json"), "utf8")),
      )
      if (
        !manifest.data?.maps.some(
          (map) => map.original === file || map.enhanced === file,
        )
      )
        return missing()
    }
    await using stack = new AsyncDisposableStack()
    const handle = stack.use(await open(join(directory, file ?? "maps.json")))
    const stats = await handle.stat()
    if (!stats.size) return missing()
    const etag = `"${stats.size.toString(16)}-${stats.mtimeMs.toString(16)}"`
    const extension = file && extname(file).slice(1)
    const headers = {
      ETag: etag,
      "Last-Modified": stats.mtime.toUTCString(),
      "Content-Type": extension
        ? `image/${extension === "jpg" ? "jpeg" : extension}`
        : "application/json",
      "Content-Length": String(stats.size),
      "Cache-Control": "private, no-cache",
    }
    if (
      request.headers
        .get("if-none-match")
        ?.split(",")
        .some(
          (value) =>
            value.trim() === "*" || value.trim().replace(/^W\//, "") === etag,
        )
    )
      return new Response(null, { status: 304, headers })
    stack.move()
    return await respondWithFile(
      request,
      handle,
      { start: 0, end: stats.size - 1 },
      { headers },
    )
  } catch (err) {
    if (isMissing(err) || err instanceof SyntaxError) return missing()
    throw err
  } finally {
    mapStorage.lock.unlock()
  }
}
