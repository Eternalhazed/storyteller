import { randomUUID } from "node:crypto"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { aborted } from "node:util"

import { NextResponse } from "next/server"
import { z } from "zod"

import { withHasPermission } from "@/auth/auth"
import { getSetting } from "@/database/settings"
import { CACHE_DIR } from "@/directories"
import { AntiqueMapError, createAntiqueMap } from "@/images/antiqueMap"
import { hashImage } from "@/images/store"
import type { UUID } from "@/uuid"

export const dynamic = "force-dynamic"

const EDITION = "antique-v1"
const MAX_BYTES = 16 * 1024 * 1024
const HOUR_MS = 60 * 60 * 1000

type Result = Buffer | 429 | 503
type Reader = { busy: boolean; starts: number[] }

// Single server process: join identical requests before even checking the cache.
const pending = new Map<string, Promise<Result>>()
const readers = new Map<UUID, Reader>()

async function loadOrCreate(
  path: string,
  userId: UUID,
  input: Buffer,
  signal: AbortSignal,
): Promise<Result> {
  try {
    return await readFile(path, { signal })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }

  const apiKey = (await getSetting("openRouterApiKey"))?.trim()
  if (!apiKey) return 503
  const reader: Reader = readers.get(userId) ?? { busy: false, starts: [] }
  if (reader.busy) return 429
  const cutoff = Date.now() - HOUR_MS
  reader.starts = reader.starts.filter((start) => start > cutoff)
  if (reader.starts.length >= 12) return 429
  reader.busy = true
  readers.set(userId, reader)
  try {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    signal.throwIfAborted()
    // A failed provider call can still be billed.
    reader.starts.push(Date.now())
    const jpeg = await createAntiqueMap(input, apiKey, signal)
    const temp = `${path}.${randomUUID()}.tmp`
    try {
      await writeFile(temp, jpeg, { mode: 0o600, flag: "wx", signal })
      await rename(temp, path)
    } catch (error) {
      await rm(temp, { force: true })
      throw error
    }
    return jpeg
  } finally {
    reader.busy = false
  }
}

function failure(status: number) {
  return NextResponse.json(
    { message: "The antique map could not be created." },
    { status },
  )
}

/** @summary Create a private antique edition of an uploaded reader map */
export const POST = withHasPermission("bookRead")(async (request) => {
  const userId = request.auth.user.id
  if (!z.uuid().safeParse(userId).success) return failure(401)
  if (request.headers.get("X-Map-Edition") !== EDITION) return failure(400)
  const contentType = request.headers.get("Content-Type")?.toLowerCase()
  if (contentType !== "application/octet-stream") return failure(415)
  if (Number(request.headers.get("Content-Length")) > MAX_BYTES)
    return failure(413)
  if (!request.body) return failure(400)

  const timeout = AbortSignal.timeout(95_000)
  const signal = AbortSignal.any([request.signal, timeout])
  let size = 0
  let input: Buffer
  try {
    const bounded = request.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          size += chunk.byteLength
          if (size > MAX_BYTES) throw new RangeError()
          controller.enqueue(chunk)
        },
      }),
      { signal },
    )
    input = Buffer.from(await new Response(bounded).arrayBuffer())
  } catch {
    if (timeout.aborted) return failure(504)
    return failure(size > MAX_BYTES ? 413 : 400)
  }
  if (!input.length) return failure(400)

  try {
    const path = join(CACHE_DIR, EDITION, userId, `${hashImage(input)}.jpg`)
    let result = pending.get(path)
    if (!result) {
      result = loadOrCreate(path, userId, input, signal).finally(() => {
        pending.delete(path)
      })
      pending.set(path, result)
    }
    // A slow upload can join a newer request with a later deadline.
    const jpeg = await Promise.race([result, aborted(signal, request)])
    if (!jpeg) return failure(timeout.aborted ? 504 : 400)
    if (typeof jpeg === "number") return failure(jpeg)
    return new Response(new Uint8Array(jpeg), {
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": "private, no-store",
      },
    })
  } catch (error) {
    if (timeout.aborted) return failure(504)
    return failure(error instanceof AntiqueMapError ? error.status : 500)
  }
})
