import { randomUUID } from "node:crypto"
import { createWriteStream } from "node:fs"
import { chmod, rename, rm, stat, utimes } from "node:fs/promises"
import { dirname, join } from "node:path"
import { pipeline } from "node:stream/promises"

import { ZipFile } from "yazl"

import { MemoryAdapter } from "./adapters/memory.ts"
import { Epub } from "./index.tsx"
import { NS, parse, serialize } from "./xml.ts"
import { openZip } from "./zip.node.ts"

export type ReadaloudDefect = {
  kind:
    | "missing-file"
    | "unreadable-epub"
    | "no-media-overlays"
    | "missing-overlay-item"
    | "missing-smil-file"
    | "empty-smil"
    | "missing-audio-src"
    | "missing-text-src"
    | "raw-href"
  entry?: string
}

const origin = "https://epub.invalid"

// Local EPUB paths use the same segment encoding as the manifest writer. In
// particular commas are encoded along with spaces. Existing escapes, query
// delimiters, fragments and external link semantics must survive the rewrite.
function normalizeReference(href: string): string {
  const boundary = href.search(/[?#]/u)
  const path = boundary < 0 ? href : href.slice(0, boundary)
  const suffix = boundary < 0 ? "" : href.slice(boundary)
  const external = /^(?:[a-z][\da-z+.-]*:|\/\/)/iu.test(path)
  const localPath = /%[\da-f]{2}|[^a-z\d_.!~*'()/-]/giu
  // oxlint-disable-next-line no-control-regex
  const urlChars = /%[\da-f]{2}|%(?![\da-f]{2})|[^\x21-\x7e]|["<>\\^`{|}]/giu
  const encode = (value: string) =>
    value.startsWith("%") && value.length === 3
      ? value
      : encodeURIComponent(value)
  return (
    path.replace(external ? urlChars : localPath, encode) +
    suffix.replace(urlChars, encode)
  )
}

function archiveBase(entry: string): URL {
  return new URL(
    `${origin}/${entry.split("/").map(encodeURIComponent).join("/")}`,
  )
}

function resolveEntry(base: URL, href: string): string | null {
  if (!href || /^(?:[a-z][\da-z+.-]*:|\/\/)/iu.test(href)) return null
  const url = URL.parse(href, base)
  if (!url || url.origin !== origin) return null
  try {
    return decodeURIComponent(url.pathname.slice(1))
  } catch {
    return null
  }
}

function parseXml(source: string) {
  return parse(source, "text/xml", ({ level, message }) => {
    if (level !== "warning") throw new Error(message)
  })
}

async function inspectPublication(
  filepath: string,
  replacements?: Map<string, string>,
  archiveEntries: readonly string[] = [],
): Promise<ReadaloudDefect[]> {
  let storage: MemoryAdapter
  try {
    storage = await MemoryAdapter.init(filepath, { cache: false })
  } catch (error) {
    return [
      {
        kind:
          error instanceof Error && "code" in error && error.code === "ENOENT"
            ? "missing-file"
            : "unreadable-epub",
      },
    ]
  }
  using epub = new Epub(MemoryAdapter, storage, undefined, true)
  const defects: ReadaloudDefect[] = []
  function normalized(href: string, entry: string): string {
    const encoded = normalizeReference(href)
    if (encoded !== href) defects.push({ kind: "raw-href", entry })
    return encoded
  }

  try {
    const packageEntry = await epub.getRootfile()
    const packageBase = archiveBase(packageEntry)
    const opf = parseXml(await epub.getPackageDocumentSource())
    const manifest = Array.from(opf.documentElement?.children ?? []).find(
      (element) => element.localName === "manifest",
    )
    if (!manifest) return [{ kind: "unreadable-epub" }]

    const items = new Map<string, string>()
    const overlayIds = new Set<string>()
    const smilRefs = new Set<string>()
    const navRefs = new Map<string, "href" | "src">()
    let changed = false
    for (const item of Array.from(manifest.children)) {
      if (item.localName !== "item") continue
      const href = item.getAttribute("href") ?? ""
      const encoded = normalized(href, packageEntry)
      if (replacements && encoded !== href) {
        item.setAttribute("href", encoded)
        changed = true
      }
      const id = item.getAttribute("id")
      if (id) items.set(id, encoded)
      const overlayId = item.getAttribute("media-overlay")
      if (overlayId !== null) overlayIds.add(overlayId)
      const type = item.getAttribute("media-type")
      if (type === "application/smil+xml") smilRefs.add(encoded)
      if (type === "application/x-dtbncx+xml") navRefs.set(encoded, "src")
      if (item.getAttribute("properties")?.split(/\s+/u).includes("nav")) {
        navRefs.set(encoded, "href")
      }
    }
    if (changed) replacements?.set(packageEntry, serialize(opf))

    if (!overlayIds.size) defects.push({ kind: "no-media-overlays" })
    for (const id of overlayIds) {
      const href = items.get(id)
      if (!href) defects.push({ kind: "missing-overlay-item" })
      else smilRefs.add(href)
    }

    const smilEntries = new Set(
      archiveEntries.filter((entry) => entry.toLowerCase().endsWith(".smil")),
    )
    for (const href of smilRefs) {
      const entry = resolveEntry(packageBase, href)
      if (!entry || !(await storage.exists(entry))) {
        defects.push({
          kind: "missing-smil-file",
          entry: entry ?? packageEntry,
        })
      } else {
        smilEntries.add(entry)
      }
    }

    for (const entry of smilEntries) {
      const source = await storage.read(entry, "utf-8")
      if (!source.trim()) {
        defects.push({ kind: "empty-smil", entry })
        continue
      }
      const smil = parseXml(source)
      const smilBase = archiveBase(entry)
      if (smil.getElementsByTagNameNS("*", "par").length === 0) {
        defects.push({ kind: "empty-smil", entry })
      }
      let changed = false
      for (const element of Array.from(smil.getElementsByTagName("*"))) {
        const textref = element.getAttributeNodeNS(NS.epub, "textref")
        if (textref) {
          const encoded = normalized(textref.value, entry)
          if (replacements && encoded !== textref.value) {
            element.setAttributeNS(NS.epub, textref.name, encoded)
            changed = true
          }
        }
        const type = element.localName
        if (type !== "text" && type !== "audio") continue
        const src = element.getAttribute("src") ?? ""
        const encoded = normalized(src, entry)
        if (replacements && encoded !== src) {
          element.setAttribute("src", encoded)
          changed = true
        }
        const target = resolveEntry(smilBase, encoded)
        if (!target || !(await storage.exists(target))) {
          defects.push({
            kind: type === "text" ? "missing-text-src" : "missing-audio-src",
            entry,
          })
        }
      }
      if (changed) replacements?.set(entry, serialize(smil))
    }

    for (const [href, attribute] of navRefs) {
      const entry = resolveEntry(packageBase, href)
      if (!entry || !(await storage.exists(entry))) continue
      const nav = parseXml(await storage.read(entry, "utf-8"))
      let changed = false
      for (const element of Array.from(nav.getElementsByTagName("*"))) {
        const link = element.getAttribute(attribute)
        if (link === null) continue
        const encoded = normalized(link, entry)
        if (encoded !== link) {
          element.setAttribute(attribute, encoded)
          changed = true
        }
      }
      if (changed) replacements?.set(entry, serialize(nav))
    }
    return defects
  } catch {
    return [...defects, { kind: "unreadable-epub" }]
  }
}

/** Inspect navigation and overlay XML and the ZIP index, never audio bodies. */
export async function inspectReadaloud(
  filepath: string,
): Promise<ReadaloudDefect[]> {
  return await inspectPublication(filepath)
}

async function writeNormalizedArchive(
  filepath: string,
  target: string,
): Promise<boolean> {
  await using archive = await openZip(filepath, { includeDirectories: true })
  const replacements = new Map<string, string>()
  await inspectPublication(
    filepath,
    replacements,
    archive.entries.map((entry) => entry.filename),
  )
  if (!replacements.size) return false

  // The uncompressed mimetype entry must come first in an EPUB.
  const mimetype = archive.entries.find(
    (entry) => entry.filename === "mimetype",
  )
  const mimetypeData = mimetype ? Buffer.from(await mimetype.read()) : null

  const zip = new ZipFile()
  const output = createWriteStream(target, { flags: "wx" })
  zip.once("error", (error: Error) => output.destroy(error))
  const done = pipeline(zip.outputStream, output)
  try {
    if (mimetypeData)
      zip.addBuffer(mimetypeData, "mimetype", { compress: false })
    for (const entry of archive.entries) {
      if (entry === mimetype) continue
      const name = entry.filename
      const replacement = replacements.get(name)
      if (replacement !== undefined) {
        zip.addBuffer(Buffer.from(replacement), name)
      } else if (name.endsWith("/")) {
        zip.addEmptyDirectory(name)
      } else {
        zip.addReadStreamLazy(
          name,
          { compress: entry.compressedSize < entry.uncompressedSize },
          (callback) => {
            void entry.openReadStream().then(
              (stream) => {
                callback(null, stream)
              },
              (error: unknown) => {
                output.destroy(
                  error instanceof Error
                    ? error
                    : new Error("Cannot read EPUB archive entry", {
                        cause: error,
                      }),
                )
              },
            )
          },
        )
      }
    }
    zip.end()
    await done
    return true
  } catch (error) {
    output.destroy()
    await done.catch(() => undefined)
    throw error
  }
}

/** Rewrite only XML references; leave every other archive entry intact. */
export async function normalizeReadaloudHrefs(
  filepath: string,
): Promise<boolean> {
  const original = await stat(filepath)
  const temp = join(dirname(filepath), `.readaloud-hrefs-${randomUUID()}.tmp`)
  try {
    if (!(await writeNormalizedArchive(filepath, temp))) return false
    await chmod(temp, original.mode)
    const staged = await stat(temp)
    const previousSecond = Math.floor(original.mtimeMs / 1000)
    if (
      staged.size === original.size &&
      Math.floor(staged.mtimeMs / 1000) === previousSecond
    ) {
      await utimes(temp, staged.atime, previousSecond + 1)
    }
    const current = await stat(filepath)
    if (
      current.dev !== original.dev ||
      current.ino !== original.ino ||
      current.size !== original.size ||
      current.mtimeMs !== original.mtimeMs
    ) {
      throw new Error("Readaloud changed during href normalization")
    }
    await rename(temp, filepath)
    return true
  } finally {
    await rm(temp, { force: true })
  }
}
