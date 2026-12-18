import { File } from "expo-file-system"
import { getInfoAsync } from "expo-file-system/legacy"
import { fetch } from "expo/fetch"

import { readServerSession } from "@/auth/serverSession"
import { type UUID, randomUUID } from "@/uuid"

import { getLocalMapDirectoryUrl } from "./files"

export type MapAccount = { uuid: UUID; username: string; baseUrl: string }
export type MapEdition = "Original" | "Enhanced" | "Antique"
export type AntiqueEdition = { file: UUID; source?: string }
export type MapSource = { uri: string; fingerprint: string; canUpload: boolean }
export type MapPreference = {
  edition: MapEdition
  file?: UUID
  antiques?: AntiqueEdition[]
}

const maxBytes = 16 * 1024 * 1024

export async function mapSource(uri: string): Promise<MapSource> {
  const info = await getInfoAsync(uri, { md5: true })
  if (!info.exists || !info.md5 || !info.size) throw new Error("Missing map")
  return { uri, fingerprint: info.md5, canUpload: info.size <= maxBytes }
}

export async function inspectEnhancement(uri: string) {
  try {
    return await mapSource(uri)
  } catch {
    return { error: "Couldn’t check the Enhanced map for Antique creation." }
  }
}

export function antiqueFile(bookUuid: UUID, id: UUID) {
  return new File(getLocalMapDirectoryUrl(bookUuid), `${id}.jpg`)
}

export class MapRequestError extends Error {}

// Map pages unmount when turning pages, even while a paid request is running.
const pending = new Set<string>()
const listeners = new Set<() => void>()

export function subscribeAntiques(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function creatingAntique(key: string) {
  return pending.has(key)
}

export async function saveAntiqueMap(
  key: string,
  bookUuid: UUID,
  account: MapAccount,
  uri: string,
  remember: (file: UUID) => Promise<boolean>,
) {
  if (pending.has(key)) return
  pending.add(key)
  try {
    for (const notify of listeners) notify()
    const jpeg = await downloadAntique(account, uri)
    const id = randomUUID()
    const target = antiqueFile(bookUuid, id)
    target.parentDirectory.create({ intermediates: true, idempotent: true })
    let saved = false
    try {
      target.write(jpeg)
      saved = await remember(id)
    } finally {
      if (!saved && target.exists) target.delete()
    }
  } finally {
    pending.delete(key)
    for (const notify of listeners) notify()
  }
}

async function downloadAntique(account: MapAccount, uri: string) {
  const { server, token } = await readServerSession(account.uuid)
  if (
    !token ||
    server.username !== account.username ||
    server.baseUrl !== account.baseUrl
  )
    throw new MapRequestError("Sign in again to create this map.")
  const file = new File(uri)
  if (!file.exists || !file.size || file.size > maxBytes)
    throw new MapRequestError("Choose a downloaded map of 16 MB or less.")
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 105_000)
  try {
    const url = new URL("/api/v2/helper/antique-map", server.baseUrl)
    const result = await fetch(url.toString(), {
      method: "POST",
      credentials: "omit",
      redirect: "error",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/octet-stream",
        "X-Map-Edition": "antique-v1",
      },
      // Passing File directly replaces our binary content type with image/png.
      body: await file.arrayBuffer(),
    })
    if (result.status === 429)
      throw new MapRequestError(
        "Map generation is busy or at its hourly limit. Try later.",
      )
    if (result.status === 404 || result.status === 503)
      throw new MapRequestError("Antique maps aren’t set up on this server.")
    if (result.status === 401 || result.status === 403)
      throw new MapRequestError("Sign in with permission to read books.")
    if (!result.ok || result.headers.get("content-type") !== "image/jpeg")
      throw new MapRequestError("The server couldn’t create this edition.")
    if (Number(result.headers.get("content-length")) > maxBytes)
      throw new MapRequestError("The returned map was too large.")
    const jpeg = new Uint8Array(await result.arrayBuffer())
    if (
      jpeg.byteLength > maxBytes ||
      jpeg[0] !== 255 ||
      jpeg[1] !== 216 ||
      jpeg.at(-2) !== 255 ||
      jpeg.at(-1) !== 217
    )
      throw new MapRequestError("The map download was incomplete.")
    const current = await readServerSession(account.uuid)
    if (
      !current.token ||
      current.server.username !== account.username ||
      current.server.baseUrl !== account.baseUrl ||
      !file.exists
    )
      throw new MapRequestError("The map or signed-in reader changed.")
    return jpeg
  } finally {
    clearTimeout(timeout)
  }
}
