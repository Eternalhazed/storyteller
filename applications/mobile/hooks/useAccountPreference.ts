import AsyncStorage from "@react-native-async-storage/async-storage"
import { useCallback, useEffect, useSyncExternalStore } from "react"

import { logger } from "@/logger"
import { useListServersQuery } from "@/store/localApi"
import { activeAccountsKey } from "@/store/readingPersonalization"

const PREFIX = "storyteller.account-preferences."
const listeners = new Set<() => void>()
let values: ReadonlyMap<string, { value: unknown; failed?: boolean }> =
  new Map()
const pending = new Map<string, Promise<unknown>>()

export function subscribeAccountPreferences(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getAccountPreferencesSnapshot() {
  return values
}

function publish(key: string, value: unknown, failed = false) {
  // Publish the data itself, so a suspended tab always reads a consistent
  // snapshot rather than projecting a mutable store from a version number.
  values = new Map(values).set(key, { value, failed })
  for (const listener of listeners) listener()
}

function queue<T>(key: string, run: () => Promise<T>) {
  const result = (pending.get(key) ?? Promise.resolve()).then(run, run)
  pending.set(key, result)
  function release() {
    if (pending.get(key) === result) pending.delete(key)
  }
  void result.then(release, release)
  return result
}

async function load(key: string) {
  if (values.has(key) && !values.get(key)?.failed) return
  try {
    const raw = await AsyncStorage.getItem(PREFIX + key)
    publish(key, raw === null ? undefined : (JSON.parse(raw) as unknown))
  } catch {
    // Leave the scoped setting usable even when a stored value is unreadable.
    logger.error("Could not load an account preference")
    publish(key, undefined, true)
  }
}

export function loadAccountPreference(key: string) {
  if (pending.has(key) || (values.has(key) && !values.get(key)?.failed)) return
  void queue(key, () => load(key))
}

export function getAccountPreference<T>(
  key: string,
  fallback: T,
  snapshot = values,
): T {
  const stored = snapshot.get(key)?.value
  return stored === undefined ? fallback : (stored as T)
}

export function updateAccountPreference<T>(
  key: string,
  fallback: T,
  update: (previous: T) => T,
) {
  return queue(key, async () => {
    await load(key)
    const previous = getAccountPreference(key, fallback)
    const next = update(previous)
    if (next === previous) return
    await AsyncStorage.setItem(PREFIX + key, JSON.stringify(next))
    publish(key, next)
  })
}

/** Device-only setting, private to the currently signed-in set of readers. */
export function useAccountPreference<T>(name: string, fallback: T) {
  const { currentData: servers } = useListServersQuery()
  const key = servers && JSON.stringify([name, activeAccountsKey(servers)])
  const snapshot = useSyncExternalStore(subscribeAccountPreferences, () =>
    key === undefined ? undefined : values.get(key),
  )
  useEffect(() => {
    if (key !== undefined) loadAccountPreference(key)
  }, [key])
  const setValue = useCallback(
    (value: T | ((previous: T) => T)) => {
      if (key === undefined)
        return Promise.reject(new Error("Reader not ready"))
      return updateAccountPreference(key, fallback, (previous) =>
        typeof value === "function"
          ? (value as (current: T) => T)(previous)
          : value,
      )
    },
    [fallback, key],
  )
  return {
    value: snapshot?.value === undefined ? fallback : (snapshot.value as T),
    ready: snapshot !== undefined,
    loadFailed: !!snapshot?.failed,
    setValue,
  }
}
