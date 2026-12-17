import * as FileSystem from "expo-file-system/legacy"

import { readServerSession } from "@/auth/serverSession"
import { getBook } from "@/database/books"
import { type UUID, randomUUID } from "@/uuid"

import { getLocalServerMapsDirectoryUrl } from "./files"
import { writeAtomic } from "./writeAtomic"

const schema = 1
const metadataFile = "maps.metadata.json"
const generationName = /^[\da-f-]{36}$/iu
const refreshing = new Set<UUID>()

type MapInfo = { id: string; title: string; width: number; height: number }
export type BookMap = MapInfo & { uri: string; enhancedUri: string | null }
type MapEntry = MapInfo & { original: string; enhanced: string | null }
type Metadata = {
  etag: string | null
  schemaVersion: number
  supported: boolean
  directory: UUID
}

function parseManifest(json: string) {
  const manifest = JSON.parse(json) as {
    schemaVersion: number
    generator: { version: number }
    maps: MapEntry[]
  } | null
  if (
    !manifest ||
    !Number.isSafeInteger(manifest.schemaVersion) ||
    manifest.schemaVersion < 1
  )
    return null
  if (manifest.schemaVersion !== schema)
    return { schemaVersion: manifest.schemaVersion, maps: [] }
  const { generator, maps } = manifest
  if (
    !Number.isSafeInteger(generator?.version) ||
    generator.version < 1 ||
    !Array.isArray(maps) ||
    maps.length > 64
  )
    return null
  for (const [index, map] of maps.entries()) {
    if (
      !map ||
      map.id !== String(index + 1) ||
      typeof map.title !== "string" ||
      !map.title.trim() ||
      !Number.isSafeInteger(map.width) ||
      map.width < 1 ||
      map.width > 4096 ||
      !Number.isSafeInteger(map.height) ||
      map.height < 1 ||
      map.height > 4096 ||
      map.width * map.height > 8_000_000 ||
      typeof map.original !== "string" ||
      !/^[0-9]{1,2}-original\.(jpg|png|webp|gif)$/u.test(map.original) ||
      !map.original.startsWith(`${map.id}-`) ||
      (map.enhanced !== null && map.enhanced !== `${map.id}-enhanced.jpg`)
    )
      return null
  }
  return manifest
}

async function readCache(root: string) {
  try {
    const metadata = JSON.parse(
      await FileSystem.readAsStringAsync(root + metadataFile),
    ) as Metadata | null
    if (
      !metadata ||
      typeof metadata.directory !== "string" ||
      !generationName.test(metadata.directory) ||
      (metadata.etag !== null && typeof metadata.etag !== "string") ||
      !Number.isSafeInteger(metadata.schemaVersion) ||
      metadata.schemaVersion < 1 ||
      metadata.supported !== (metadata.schemaVersion === schema)
    )
      return null
    if (!metadata.supported) return { etag: metadata.etag, maps: [] }
    const directory = `${root}${metadata.directory}/`
    const manifest = parseManifest(
      await FileSystem.readAsStringAsync(directory + "maps.json"),
    )
    if (manifest?.schemaVersion !== schema) return null
    const maps: BookMap[] = []
    if (manifest.maps.length) {
      const files = new Set(await FileSystem.readDirectoryAsync(directory))
      for (const {
        id,
        title,
        width,
        height,
        original,
        enhanced,
      } of manifest.maps) {
        if (!files.has(original) || (enhanced && !files.has(enhanced)))
          return null
        maps.push({
          id,
          title,
          width,
          height,
          uri: directory + original,
          enhancedUri: enhanced && directory + enhanced,
        })
      }
    }
    return { etag: metadata.etag, maps }
  } catch {
    return null
  }
}

export async function readLocalBookMaps(bookUuid: UUID): Promise<BookMap[]> {
  return (await readCache(getLocalServerMapsDirectoryUrl(bookUuid)))?.maps ?? []
}

function removeGeneration(path: string) {
  return FileSystem.deleteAsync(path, { idempotent: true }).catch(
    () => undefined,
  )
}

export async function refreshLocalBookMaps(bookUuid: UUID) {
  // Opening a book just as its download finishes must not start a competing writer.
  if (refreshing.has(bookUuid)) return false
  refreshing.add(bookUuid)
  let staging: string | undefined
  try {
    const book = await getBook(bookUuid)
    if (
      !book?.serverUuid ||
      (book.ebook?.downloadStatus !== "DOWNLOADED" &&
        book.readaloud?.downloadStatus !== "DOWNLOADED")
    )
      return false
    const { server, token } = await readServerSession(book.serverUuid)
    if (!token || server.username !== book.readerUsername) return false
    const root = getLocalServerMapsDirectoryUrl(bookUuid)
    const cached = await readCache(root)
    const url = new URL(
      `/api/v2/books/${bookUuid}/maps`,
      server.baseUrl,
    ).toString()
    const headers = { Authorization: `Bearer ${token}` }
    const response = await fetch(url, {
      credentials: "omit",
      headers: {
        ...headers,
        ...(cached?.etag && { "If-None-Match": cached.etag }),
      },
    })
    if (response.status !== 200) return false
    const json = await response.text()
    const manifest = parseManifest(json)
    if (!manifest) return false

    // File names repeat across editions. Publish one immutable directory at a time.
    const metadata: Metadata = {
      etag: response.headers.get("ETag"),
      schemaVersion: manifest.schemaVersion,
      supported: manifest.schemaVersion === schema,
      directory: randomUUID(),
    }
    staging = `${root}${metadata.directory}/`
    await FileSystem.makeDirectoryAsync(staging, { intermediates: true })
    for (const map of manifest.maps) {
      for (const name of [map.original, map.enhanced]) {
        if (!name) continue
        const result = await FileSystem.downloadAsync(
          `${url}/${name}`,
          staging + name,
          { headers },
        )
        if (result.status !== 200) return false
        const info = await FileSystem.getInfoAsync(staging + name)
        if (!info.exists || info.isDirectory || !info.size) return false
      }
    }
    await FileSystem.writeAsStringAsync(staging + "maps.json", json)
    const current = await getBook(bookUuid)
    if (
      current?.serverUuid !== book.serverUuid ||
      current.readerUsername !== book.readerUsername ||
      (current.ebook?.downloadStatus !== "DOWNLOADED" &&
        current.readaloud?.downloadStatus !== "DOWNLOADED")
    )
      return false
    await writeAtomic(root + metadataFile, JSON.stringify(metadata))
    staging = undefined
    const entries = await FileSystem.readDirectoryAsync(root).catch(() => [])
    for (const entry of entries) {
      if (generationName.test(entry) && entry !== metadata.directory)
        await removeGeneration(root + entry)
    }
    return true
  } catch {
    // An optional map refresh must never discard an offline copy on failure.
    return false
  } finally {
    if (staging) await removeGeneration(staging)
    refreshing.delete(bookUuid)
  }
}
