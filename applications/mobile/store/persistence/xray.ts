import * as FileSystem from "expo-file-system/legacy"

import { type UUID, randomUUID } from "@/uuid"

import { getLocalBookXrayDirectoryUrl } from "./files"
import { writeAtomic } from "./writeAtomic"
import {
  type XrayCacheFiles,
  readXrayCache,
  readXrayCacheMetadata,
  writeXrayCache,
} from "./xrayCache"

function cacheFiles(bookUuid: UUID): XrayCacheFiles {
  const directory = getLocalBookXrayDirectoryUrl(bookUuid)
  return {
    read: (name) => FileSystem.readAsStringAsync(`${directory}${name}`),
    write: (name, contents) => writeAtomic(`${directory}${name}`, contents),
    remove: (name) =>
      FileSystem.deleteAsync(`${directory}${name}`, { idempotent: true }),
    newDataFile: () => `xray-${randomUUID()}.json`,
  }
}

export async function readLocalBookXray(bookUuid: UUID) {
  return readXrayCache(cacheFiles(bookUuid))
}

export async function readLocalBookXrayMetadata(bookUuid: UUID) {
  return readXrayCacheMetadata(cacheFiles(bookUuid))
}

export async function writeLocalBookXray(
  bookUuid: UUID,
  cached: { json: string; etag: string | null },
) {
  await FileSystem.makeDirectoryAsync(getLocalBookXrayDirectoryUrl(bookUuid), {
    intermediates: true,
  })
  return writeXrayCache(cacheFiles(bookUuid), cached)
}
