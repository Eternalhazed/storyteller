import { createHash } from "node:crypto"
import { type FileHandle, open } from "node:fs/promises"

import { createReadableStreamFromReadable } from "@remix-run/node"

import { MediaType } from "@storyteller/media-types"

import { isMissing } from "@/assets/bookMaps"
import { logger } from "@/logging"

export type ByteRange = { start: number; end: number }

export const UNSATISFIABLE = "unsatisfiable"

export type RequestedRange = ByteRange | typeof UNSATISFIABLE | null

export function parseByteRange(
  header: string | null,
  size: number,
): RequestedRange {
  if (!header?.startsWith("bytes=")) return null

  const specs = header.slice("bytes=".length).split(",")
  if (specs.length !== 1) return null

  const parts = (specs[0] ?? "").split("-")
  if (parts.length !== 2) return null

  const startText = (parts[0] ?? "").trim()
  const endText = (parts[1] ?? "").trim()

  if (startText === "") {
    const suffix = Number(endText)
    if (endText === "" || !Number.isInteger(suffix) || suffix < 0) return null
    if (suffix === 0 || size === 0) return UNSATISFIABLE
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }

  const start = Number(startText)
  if (!Number.isInteger(start) || start < 0) return null
  if (start >= size) return UNSATISFIABLE
  if (endText === "") return { start, end: size - 1 }

  const end = Number(endText)
  if (!Number.isInteger(end) || end < start) return null

  return { start, end: Math.min(end, size - 1) }
}

/**
 * Answer with part of an open file, taking over its handle.
 *
 * Next never reads or cancels the body of a HEAD request, or of a client that
 * left before the response was ready. A handle dropped that way is closed by
 * the garbage collector, which is a fatal error in current Node versions.
 */
export async function respondWithFile(
  request: Request,
  file: FileHandle,
  { start, end }: ByteRange,
  init: ResponseInit,
): Promise<Response> {
  if (request.method === "HEAD" || request.signal.aborted || end < start) {
    await file.close()
    return new Response(null, init)
  }

  // closes the handle when it ends, fails or is destroyed
  const stream = file.createReadStream({ start, end })
  const onAbort = () => stream.destroy()
  request.signal.addEventListener("abort", onAbort, { once: true })
  stream.once("close", () => {
    request.signal.removeEventListener("abort", onAbort)
  })
  stream.on("error", (error) => {
    const clientAbort =
      error.name === "ResponseAborted" ||
      error.message === "aborted" ||
      ("code" in error && error.code === "ERR_STREAM_PREMATURE_CLOSE")

    if (clientAbort) {
      logger.debug({ msg: "download aborted by client", err: error })
      return
    }
    logger.error({ msg: "download stream error", err: error })
  })

  return new Response(createReadableStreamFromReadable(stream), init)
}

export async function streamPartialFile(
  request: Request,
  filepath: string,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  await using stack = new AsyncDisposableStack()
  let file: FileHandle
  try {
    file = stack.use(await open(filepath))
  } catch (error) {
    if (!isMissing(error)) throw error
    return new Response(null, {
      status: 404,
      headers: { "Cache-Control": "no-cache, no-store, must-revalidate" },
    })
  }

  const stats = await file.stat()
  const mimeType = MediaType.fromPath(filepath)?.mime
  const lastModified = new Date(stats.mtime).toISOString()
  const etagBase = `${stats.mtime.valueOf()}-${stats.size}`
  const etag = `"${createHash("md5").update(etagBase).digest("hex")}"`

  const ifRange = request.headers.get("If-Range")?.valueOf()
  const requested =
    !ifRange || ifRange === etag || ifRange === lastModified
      ? parseByteRange(request.headers.get("Range"), stats.size)
      : null

  if (requested === UNSATISFIABLE) {
    return new Response(null, {
      status: 416,
      headers: {
        "Accept-Ranges": "bytes",
        "Content-Range": `bytes */${stats.size}`,
      },
    })
  }

  const { start, end } = requested ?? { start: 0, end: stats.size - 1 }

  stack.move()
  return await respondWithFile(
    request,
    file,
    { start, end },
    {
      status: requested ? 206 : 200,
      headers: {
        "Content-Type": mimeType ?? MediaType.OCTET_STREAM.mime,
        "Content-Length": `${end - start + 1}`,
        "Accept-Ranges": "bytes",
        "Last-Modified": lastModified,
        Etag: etag,
        ...(requested && {
          "Content-Range": `bytes ${start}-${end}/${stats.size}`,
        }),
        ...extraHeaders,
      },
    },
  )
}
