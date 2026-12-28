import { AssertionError } from "node:assert"
import { createHash } from "node:crypto"
import { createWriteStream } from "node:fs"
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises"
import { relative, extname, join } from "node:path"
import { type Readable } from "node:stream"
import { pipeline } from "node:stream/promises"

import contentDisposition from "content-disposition"
import { after } from "next/server"
import { ZipFile } from "yazl"

import { Audiobook, type AudiobookInputs } from "@storyteller/audiobooks"
import { Epub, MemoryAdapter } from "@storyteller/epub"
import { scratchPath } from "@storyteller/fs"
import { MediaType } from "@storyteller/media-types"

import { getAudiobookTracks } from "@/assets/audiobooks.ts"
import { isMissing } from "@/assets/bookMaps"
import { getExtractedCover } from "@/assets/covers"
import { withHasPermission } from "@/auth/auth"
import {
  type BookWithRelations,
  getBook,
  getBookUuid,
  markFormatMissing,
} from "@/database/books"
import { streamPartialFile } from "@/utils/streamPartialFile"
import { type UUID } from "@/uuid"

type Params = Promise<{
  bookId: string
}>

type Format = "readaloud" | "audiobook" | "audiobook-rpf" | "ebook"

function explicitlyAccepts(
  header: string | null,
  mediaType: MediaType,
): boolean {
  if (!header) return false
  return header.split(",").some((part) => {
    const [essence = "", ...parameters] = part.split(";")
    const q = parameters
      .map((parameter) => parameter.trim().split("="))
      .find(([key]) => key?.trim().toLowerCase() === "q")?.[1]
    if (q !== undefined && !(Number.parseFloat(q) > 0)) return false
    return MediaType.fromMime(essence) === mediaType
  })
}

function determineFormat(book: BookWithRelations, format: Format | null) {
  if (format === "audiobook-rpf") {
    return "audiobook"
  }

  return (
    format ??
    (book.readaloud && "readaloud") ??
    (book.audiobook && "audiobook") ??
    (book.ebook && "ebook")
  )
}

async function getFilepath(
  book: BookWithRelations,
  format: Exclude<Format, "audiobook-rpf">,
  rpf: boolean,
) {
  const filepath = book[format]?.filepath

  if (!filepath) return null

  if (format !== "audiobook") {
    return filepath
  }

  const audioFiles = await getAudiobookTracks(filepath)

  if (audioFiles.length === 1 && !rpf) {
    // We just confirmed there was one of these
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    return join(filepath, audioFiles[0])
  }

  return await packageAudiobook(book, filepath, audioFiles, rpf)
}

const packaging = new Map<string, Promise<void>>()

/**
 * Zip an audiobook, reusing the last package while nothing in it changed. A
 * repeated or resumed download then starts at once and keeps its ETag.
 */
async function packageAudiobook(
  book: BookWithRelations,
  filepath: string,
  audioFiles: AudiobookInputs,
  rpf: boolean,
) {
  const audiocover = rpf ? await getExtractedCover(book, "audiobook") : null
  const manifest = rpf
    ? await getPackageManifest(book, filepath, audioFiles, audiocover)
    : null

  const sources = await Promise.all(
    audioFiles.map(async (audioFile) => {
      const { size, mtimeMs } = await stat(audioFile)
      return [audioFile, size, mtimeMs]
    }),
  )
  const version = createHash("md5")
    .update(JSON.stringify([sources, manifest, audiocover?.stats.mtimeMs]))
    .digest("hex")
  const directory = scratchPath("storyteller-downloads")
  const packagePath = join(directory, `${book.uuid}-${version}.zip`)

  const running = packaging.get(packagePath)
  if (running) {
    await running
    return packagePath
  }
  if (await stat(packagePath).catch(() => null)) return packagePath

  const build = (async () => {
    await mkdir(directory, { recursive: true })
    await removeStalePackages(directory, book.uuid)

    const zipfile = new ZipFile()
    const output = zipfile.outputStream as Readable
    zipfile.on("error", (error: Error) => output.destroy(error))

    for (const audioFile of audioFiles) {
      zipfile.addFile(audioFile, relative(filepath, audioFile), {
        compress: false,
      })
    }
    if (audiocover) zipfile.addBuffer(audiocover.data, audiocover.filename)
    if (manifest) {
      const data = Buffer.from(JSON.stringify(manifest))
      zipfile.addBuffer(data, "manifest.audiobook-manifest")
      zipfile.addBuffer(data, "manifest.json")
    }
    zipfile.end()

    const partial = `${packagePath}.partial`
    try {
      await pipeline(output, createWriteStream(partial))
      await rename(partial, packagePath)
    } catch (error) {
      await rm(partial, { force: true })
      throw error
    }
  })().finally(() => packaging.delete(packagePath))
  packaging.set(packagePath, build)
  await build

  return packagePath
}

/** Older packages of this book, and any book's after a day. */
async function removeStalePackages(directory: string, bookUuid: UUID) {
  const yesterday = Date.now() - 24 * 60 * 60 * 1000
  for (const name of await readdir(directory)) {
    const path = join(directory, name)
    if (packaging.has(path.replace(/\.partial$/, ""))) continue
    const stats = await stat(path).catch(() => null)
    if (stats && (name.startsWith(bookUuid) || stats.mtimeMs < yesterday)) {
      await rm(path, { force: true })
    }
  }
}

async function getPackageManifest(
  book: BookWithRelations,
  filepath: string,
  audioFiles: AudiobookInputs,
  audiocover: Awaited<ReturnType<typeof getExtractedCover>>,
) {
  const epubPath = book.readaloud?.filepath ?? book.ebook?.filepath
  // Only lends its identifier; an unreadable ebook must not fail the audiobook.
  using epub = epubPath
    ? await Epub.using(MemoryAdapter)
        .from(epubPath)
        .catch(() => null)
    : null

  using audiobook = await Audiobook.from(...audioFiles)

  return {
    "@context": "http:/readium.org/webpub-manifest/context.jsonld",
    metadata: {
      "@type": "http://schema.org/Audiobook",
      conformsTo: "https://readium.org/webpub-manifest/profiles/audiobook",
      identifier: (await epub?.getUniqueIdentifier()) ?? book.audiobook?.uuid,
      title: book.title,
      description: book.description,
      subject: book.tags.map((tag) => tag.name),
      ...(book.authors.length && {
        author:
          book.authors.length === 1
            ? book.authors[0]?.name
            : book.authors.map((author) => author.name),
      }),
      ...(book.narrators.length && {
        narrator:
          book.narrators.length === 1
            ? book.narrators[0]?.name
            : book.narrators.map((narrator) => narrator.name),
      }),
      language: book.language ?? "und",
      published: (await audiobook.getReleaseDate()) ?? undefined,
      duration: await audiobook.getDuration(),
    },
    links: [
      {
        rel: "self",
        href: "manifest.json",
        type: MediaType.AUDIOBOOK_MANIFEST.mime,
      },
    ],
    readingOrder: (await audiobook.getResources()).map(
      ({ filename, ...resource }) => ({
        ...resource,
        href: filename.replace(filepath, "").replace(/^\//, ""),
      }),
    ),
    resources: audiocover
      ? [
          {
            rel: "cover",
            href: audiocover.filename,
            type: audiocover.mimeType,
          },
        ]
      : [],
    toc: (await audiobook.getChapters()).map((chapter) => ({
      href: `${chapter.filename.replace(filepath, "").replace(/^\//, "")}#t=${chapter.start}`,
      title: chapter.title,
    })),
  }
}

/**
 * @summary Get files for a book
 * @desc The format query param should be specified as one of 'readaloud',
 *       'audiobook', or 'ebook'. This endpoint supports resumable downloads via
 *       HTTP Accept-Ranges headers.
 */
export const GET = withHasPermission<Params>("bookRead", {
  allowBasicAuth: true,
})(async (request, context) => {
  const { bookId } = await context.params
  const bookUuid = await getBookUuid(bookId)
  const book = await getBook(bookUuid, request.auth.user.id)
  if (!book) {
    return Response.json(
      { message: `Could not find book with id ${bookId}` },
      { status: 404 },
    )
  }

  const optionalFormat = request.nextUrl.searchParams.get(
    "format",
  ) as Format | null

  const format = determineFormat(book, optionalFormat)
  if (!format) {
    return Response.json(
      { message: `Book with id ${bookId} has no valid formats` },
      { status: 404 },
    )
  }
  const rpf =
    explicitlyAccepts(
      request.headers.get("Accept"),
      MediaType.AUDIOBOOK_PACKAGE,
    ) || optionalFormat === "audiobook-rpf"

  const packageExtension = MediaType.AUDIOBOOK_PACKAGE.extension ?? ""

  const normalizedTitle = book.title
    .normalize("NFD")
    .replaceAll(/\p{Diacritic}/gu, "")
    .replaceAll(/[^a-zA-Z0-9-_.~!#$&'()*+,/:;=?@[\] ]/gu, "")

  const missing = () => {
    after(() => markFormatMissing(bookUuid, format))

    return Response.json(
      { message: `Could not open ${format} for book with id ${bookId}` },
      { status: 404 },
    )
  }

  let filepath: string | null
  try {
    filepath = await getFilepath(book, format, rpf)
  } catch (error) {
    // a full disk or a failed read says nothing about the book's own files
    if (!isMissing(error) && !(error instanceof AssertionError)) throw error
    return missing()
  }

  if (!filepath) {
    return Response.json(
      { message: `Could not open ${format} for book with id ${bookId}` },
      { status: 404 },
    )
  }

  const response = await streamPartialFile(request, filepath, {
    "Content-Disposition": contentDisposition(
      `${book.title}${rpf ? packageExtension : extname(filepath)}`,
      {
        fallback: `${normalizedTitle}${rpf ? packageExtension : extname(filepath)}`,
      },
    ),
    ...(rpf && { "Content-Type": MediaType.AUDIOBOOK_PACKAGE.mime }),
    ...(format === "readaloud" &&
      book.readaloud?.fingerprint != null && {
        "X-Readaloud-Fingerprint": book.readaloud.fingerprint,
      }),
  })
  return response.status === 404 ? missing() : response
})
