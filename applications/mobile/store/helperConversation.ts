import AsyncStorage from "@react-native-async-storage/async-storage"
import { type HelperTurn } from "@storyteller/web/src/recommendations/helper"

export type ConversationEntry =
  | { role: "reader"; text: string }
  | { role: "helper"; text: string; turn: HelperTurn }

type Saved = { savedAt: number; entries: ConversationEntry[] }

/**
 * The helper keeps one conversation per reader on this device. Coming back
 * within a day picks it up where it was; after a day of quiet it starts
 * fresh, as does Start over.
 */
export const KEEP_FOR_MS = 24 * 60 * 60 * 1000

/** Per server and account, so two readers sharing a tablet never see each other's. */
function key(serverUuid: string, username: string) {
  return `helper-conversation:${serverUuid}:${username}`
}

export function restorable(
  saved: Saved | null,
  now: number,
): ConversationEntry[] | null {
  if (!saved?.entries.length || now - saved.savedAt > KEEP_FOR_MS) return null
  return saved.entries
}

export async function loadConversation(
  serverUuid: string,
  username: string,
): Promise<ConversationEntry[] | null> {
  try {
    const raw = await AsyncStorage.getItem(key(serverUuid, username))
    const entries = restorable(
      raw ? (JSON.parse(raw) as Saved) : null,
      Date.now(),
    )
    if (!entries && raw)
      await AsyncStorage.removeItem(key(serverUuid, username))
    return entries
  } catch {
    return null
  }
}

export async function saveConversation(
  serverUuid: string,
  username: string,
  entries: ConversationEntry[],
): Promise<void> {
  const storageKey = key(serverUuid, username)
  try {
    if (!entries.length) {
      await AsyncStorage.removeItem(storageKey)
      return
    }
    const saved: Saved = { savedAt: Date.now(), entries: entries.slice(-40) }
    await AsyncStorage.setItem(storageKey, JSON.stringify(saved))
  } catch {
    // A conversation that cannot be kept just starts fresh next time.
  }
}
