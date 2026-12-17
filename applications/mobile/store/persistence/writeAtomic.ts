import * as FileSystem from "expo-file-system/legacy"
import { Platform } from "react-native"

import { randomUUID } from "@/uuid"

export async function writeAtomic(uri: string, contents: string) {
  // iOS writes atomically. Android needs a same-directory temporary file and
  // rename so a failed write cannot truncate the previously downloaded copy.
  if (Platform.OS === "ios") {
    await FileSystem.writeAsStringAsync(uri, contents)
    return
  }

  const temporaryUri = `${uri}.${randomUUID()}.tmp`
  try {
    await FileSystem.writeAsStringAsync(temporaryUri, contents)
    await FileSystem.moveAsync({ from: temporaryUri, to: uri })
  } finally {
    await FileSystem.deleteAsync(temporaryUri, { idempotent: true }).catch(
      () => undefined,
    )
  }
}
