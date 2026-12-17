import { File } from "expo-file-system"
import { fetch } from "expo/fetch"

import { readServerSession } from "@/auth/serverSession"
import { type UUID, randomUUID } from "@/uuid"

import { getLocalMapDirectoryUrl } from "./files"

export type MapAccount = { uuid: UUID; username: string }
export type MapEdition = "Original" | "Enhanced" | "Antique"
export type MapPreference = { edition: MapEdition; file?: UUID }

export function antiqueFile(bookUuid: UUID, id: UUID) {
  return new File(getLocalMapDirectoryUrl(bookUuid), `${id}.jpg`)
}

export class MapRequestError extends Error {}

export async function saveAntiqueMap(
  bookUuid: UUID,
  account: MapAccount,
  uri: string,
  original: string,
) {
  const { server, token } = await readServerSession(account.uuid)
  if (!token || server.username !== account.username)
    throw new MapRequestError("Sign in again to create this map.")
  const enhanced = new File(uri)
  const maxBytes = 16 * 1024 * 1024
  const file =
    enhanced.exists && enhanced.size <= maxBytes ? enhanced : new File(original)
  if (!file.exists || file.size > maxBytes)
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
      !file.exists
    )
      throw new MapRequestError("The map or signed-in reader changed.")
    // A preference points at the new file only after the write succeeds.
    const id = randomUUID()
    const target = antiqueFile(bookUuid, id)
    target.parentDirectory.create({ intermediates: true, idempotent: true })
    target.write(jpeg)
    return id
  } finally {
    clearTimeout(timeout)
  }
}
