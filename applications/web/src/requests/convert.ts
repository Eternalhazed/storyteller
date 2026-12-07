import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, open, rename, rm, stat } from "node:fs/promises"
import { basename, extname, join } from "node:path"

import { DeliveryError } from "@/assets/library/deliver"
import { env } from "@/env"

/** A long book converts in well under a minute; this only stops a hang. */
const CONVERT_TIMEOUT_MS = 10 * 60_000

export const DRM_PROTECTED =
  "The Kindle file is DRM-protected and can't be converted; pick another version"

/**
 * Calibre's `ebook-convert`, when this server is set up with it. Without
 * it, releases only shared in a Kindle format can't be requested.
 */
export function kindleConverter(): string | null {
  const path = env.STORYTELLER_EBOOK_CONVERT_PATH
  return path && existsSync(path) ? path : null
}

/**
 * A MOBI-family file (MOBI, AZW, AZW3, PRC) says in its first record
 * whether it is encrypted: a PalmDB of type BOOKMOBI whose record 0 has a
 * nonzero encryption type at byte 12.
 */
export async function isDrmProtected(path: string): Promise<boolean> {
  const file = await open(path, "r")
  try {
    const header = Buffer.alloc(82)
    const { bytesRead } = await file.read(header, 0, header.length, 0)
    if (bytesRead < header.length) return false
    if (header.toString("latin1", 60, 68) !== "BOOKMOBI") return false
    const record = Buffer.alloc(14)
    const read = await file.read(
      record,
      0,
      record.length,
      header.readUInt32BE(78),
    )
    return read.bytesRead === record.length && record.readUInt16BE(12) !== 0
  } finally {
    await file.close()
  }
}

function lastLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1) ?? ""
  )
}

/**
 * Convert a Kindle file to EPUB inside `folder`, never next to the source,
 * which stays as it is. A finished conversion from an earlier attempt is
 * kept, so a retried import does not convert again. The result is EPUB 2;
 * the import upgrades it as it does any EPUB 2.
 */
export async function convertKindleBook(
  converter: string,
  source: string,
  folder: string,
): Promise<string> {
  const name = basename(source, extname(source))
  const target = join(folder, `${name}.epub`)
  if ((await stat(target).catch(() => null))?.size) return target
  if (await isDrmProtected(source))
    throw new DeliveryError(DRM_PROTECTED, false)
  await mkdir(folder, { recursive: true })
  // Calibre picks the output format from the extension.
  const partial = join(folder, `${name}.partial.epub`)
  await rm(partial, { force: true })
  const ran = Promise.withResolvers<{
    error: (Error & { killed?: boolean }) | null
    output: string
  }>()
  execFile(
    converter,
    [source, partial],
    {
      timeout: CONVERT_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      // Calibre's Qt needs no display this way
      env: { ...process.env, QT_QPA_PLATFORM: "offscreen" },
    },
    (error, stdout, stderr) => {
      ran.resolve({ error, output: `${stdout}\n${stderr}` })
    },
  )
  const result = await ran.promise
  if (result.error) {
    await rm(partial, { force: true })
    if (/\bDRM\b/.test(result.output)) {
      throw new DeliveryError(DRM_PROTECTED, false)
    }
    throw new DeliveryError(
      `Converting the Kindle file to EPUB failed: ${lastLine(result.output) || result.error.message}`,
      // a conversion that ran out of time may finish on a quieter check
      !!result.error.killed,
    )
  }
  await rename(partial, target)
  return target
}
