import * as SecureStore from "expo-secure-store"

import { getServer } from "@/database/servers"
import type { UUID } from "@/uuid"

const pendingByServer = new Map<UUID, Promise<unknown>>()

export async function withServerSession<T>(
  serverUuid: UUID,
  run: () => Promise<T>,
) {
  const pending = pendingByServer.get(serverUuid)
  const operation = pending ? pending.catch(() => {}).then(run) : run()
  pendingByServer.set(serverUuid, operation)
  try {
    return await operation
  } finally {
    if (pendingByServer.get(serverUuid) === operation)
      pendingByServer.delete(serverUuid)
  }
}

export function readServerSession(serverUuid: UUID) {
  return withServerSession(serverUuid, async () => {
    const server = await getServer(serverUuid)
    const token = await SecureStore.getItemAsync(`server.${serverUuid}.token`)
    return { server, token }
  })
}
