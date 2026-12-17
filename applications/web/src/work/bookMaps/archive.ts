import { posix } from "node:path"

import { type Entry, open } from "yauzl"

import { Epub, EpubVersionError, MemoryAdapter } from "@storyteller/epub"

export const DOCUMENT_LIMIT = 2 * 1024 * 1024

export function local(from: string, href: string) {
  if (!href || href.length > 4096) return null
  let path: string
  try {
    path = decodeURIComponent(href.replace(/[?#].*$/s, "").trim())
  } catch {
    return null
  }
  if (!path.trim() || path.startsWith("/") || /[:\\\p{Cc}]/u.test(path))
    return null
  const entry = posix.join(posix.dirname(from), path)
  return entry === ".." || entry.startsWith("../") ? null : entry
}

// MemoryAdapter.archiveLength returns compressed bytes. Check the central directory
// before inflating entries, including large resources in read-along EPUBs.
export function entrySizes(path: string) {
  const { promise, resolve, reject } =
    Promise.withResolvers<Map<string, number>>()
  open(path, { lazyEntries: true }, (error, zip) => {
    if (error) {
      reject(error)
      return
    }
    const sizes = new Map<string, number>()
    zip.once("error", reject)
    zip.on("entry", (entry: Entry) => {
      const { fileName, uncompressedSize } = entry
      if (
        (fileName === "META-INF/container.xml" || /\.opf$/i.test(fileName)) &&
        uncompressedSize > DOCUMENT_LIMIT
      ) {
        zip.close()
        reject(new Error("Oversized EPUB package document"))
        return
      }
      sizes.set(fileName, uncompressedSize)
      zip.readEntry()
    })
    zip.once("end", () => {
      resolve(sizes)
    })
    zip.readEntry()
  })
  return promise
}

export async function openBook(path: string) {
  try {
    return await Epub.using(MemoryAdapter).from(path, { cache: false })
  } catch (error) {
    if (!(error instanceof EpubVersionError)) throw error
    // The factory enforces EPUB 3. These read-only manifest/spine methods also
    // work for EPUB 2; don't upgrade or modify the source just to inspect it.
    return new Epub(
      MemoryAdapter,
      await MemoryAdapter.init(path, { cache: false }),
      path,
      true,
    )
  }
}
