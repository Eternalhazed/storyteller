import AsyncStorage from "@react-native-async-storage/async-storage"
import { useEffect, useSyncExternalStore } from "react"
import { AppState } from "react-native"

import { getBook } from "@/database/books"
import { describeError } from "@/describeError"
import { logger } from "@/logger"
import type { UUID } from "@/uuid"

import type { AppDispatch } from "./appState"
import { localApi } from "./localApi"
import {
  claimAutomaticReadaloudRepair,
  isReadaloudRepairPending,
  narrationRetryErrorMessage,
  type ReadaloudRepairReason,
  type ReadaloudRepairRecord,
} from "./readaloudRepairState"
import { serverApi } from "./serverApi"
import { transferFeedbackSlice } from "./slices/transferFeedbackSlice"

const STORAGE_KEY = "readaloudRepairs"
type BookKey = { serverUuid: UUID; bookUuid: UUID }
const emptyRecord: ReadaloudRepairRecord = {
  automaticAttempts: [],
  feedback: null,
}
const records: Record<string, ReadaloudRepairRecord> = {}
const listeners = new Set<() => void>()
const watches = new Map<string, { unsubscribe: () => void }>()
const settling = new Set<string>()
let loaded: Promise<void> | undefined
let pendingWrite = Promise.resolve()

function key({ serverUuid, bookUuid }: BookKey) {
  return `${serverUuid}/${bookUuid}`
}

function notify() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function load() {
  loaded ??= AsyncStorage.getItem(STORAGE_KEY).then((saved) => {
    if (saved) Object.assign(records, JSON.parse(saved))
    notify()
  })
  return loaded
}

function reportError(error: unknown) {
  logger.error(describeError(error))
}

function update(id: string, record: ReadaloudRepairRecord) {
  records[id] = record
  const snapshot = JSON.stringify(records, (_key, value) =>
    value?.outcome === "requesting" ? null : value,
  )
  pendingWrite = pendingWrite
    .catch(reportError)
    .then(() => AsyncStorage.setItem(STORAGE_KEY, snapshot))
  notify()
  return pendingWrite
}

export function useReadaloudRepairFeedback(args: BookKey | null) {
  const id = args ? key(args) : null
  useEffect(() => {
    if (id) void load().catch(reportError)
  }, [id])
  return useSyncExternalStore(subscribe, () =>
    id ? (records[id]?.feedback ?? null) : null,
  )
}

function stopWatching(id: string) {
  watches.get(id)?.unsubscribe()
  watches.delete(id)
}

function watchRepair(dispatch: AppDispatch, args: BookKey) {
  const id = key(args)
  if (watches.has(id) || AppState.currentState === "background") return
  const watch = dispatch(
    serverApi.endpoints.getBook.initiate(args, {
      forceRefetch: true,
      subscriptionOptions: { pollingInterval: 5_000 },
    }),
  )
  watches.set(id, watch)
}

export async function startReadaloudRepairWatching(dispatch: AppDispatch) {
  await load()
  function resume() {
    for (const [id, record] of Object.entries(records)) {
      if (!isReadaloudRepairPending(record.feedback)) continue
      const [serverUuid, bookUuid] = id.split("/") as [UUID, UUID]
      watchRepair(dispatch, { serverUuid, bookUuid })
    }
  }
  AppState.addEventListener("change", (state) => {
    if (state === "active") resume()
    else if (state === "background") {
      for (const id of watches.keys()) stopWatching(id)
    }
  })
  resume()
}

export async function requestReadaloudRepair(
  dispatch: AppDispatch,
  args: BookKey & {
    reason: ReadaloudRepairReason
    fingerprint: string | null
    downloadAfterRepair: boolean
    error?: string
  },
) {
  const {
    serverUuid,
    bookUuid,
    reason,
    fingerprint,
    downloadAfterRepair,
    error,
  } = args
  const id = key(args)
  const base = { reason, fingerprint, downloadAfterRepair }
  try {
    await load()
    let record = records[id] ?? emptyRecord
    if (
      record.feedback?.outcome === "requesting" ||
      isReadaloudRepairPending(record.feedback)
    ) {
      return
    }
    if (reason === "device-error") {
      const claimed = claimAutomaticReadaloudRepair(record, fingerprint)
      if (!claimed) {
        dispatch(
          transferFeedbackSlice.actions.bookTransferFailed(
            record.feedback?.fingerprint === fingerprint &&
              record.feedback.message
              ? record.feedback.message
              : "Read-along download failed. Try again from the book page.",
          ),
        )
        return
      }
      record = claimed
    }
    await update(id, {
      ...record,
      feedback: {
        ...base,
        outcome: "requesting",
        message: "Repairing narration",
      },
    })
    const result = await dispatch(
      serverApi.endpoints.repairReadaloud.initiate(
        {
          serverUuid,
          bookUuid,
          reason,
          fingerprint,
          ...(error && { error: error.slice(0, 2_000) }),
        },
        { track: false },
      ),
    ).unwrap()
    const { message } = result
    await update(id, {
      ...records[id]!,
      feedback: {
        ...records[id]!.feedback!,
        outcome: result.outcome,
        confirmedAt: Date.now(),
        message,
      },
    })
    if (reason === "device-error") {
      dispatch(transferFeedbackSlice.actions.bookTransferFailed(message))
    }
    if (result.outcome === "fixed" || result.outcome === "repairing") {
      watchRepair(dispatch, { serverUuid, bookUuid })
    }
  } catch (cause) {
    reportError(cause)
    const message = narrationRetryErrorMessage(cause)
    await update(id, {
      ...(records[id] ?? emptyRecord),
      feedback: {
        ...(records[id]?.feedback ?? base),
        outcome: "failed",
        message,
      },
    }).catch(reportError)
    if (reason === "device-error") {
      dispatch(transferFeedbackSlice.actions.bookTransferFailed(message))
    }
  }
}

export async function cancelReadaloudRepairDownload(args: BookKey) {
  await load().catch(reportError)
  const id = key(args)
  const record = records[id]
  if (!record?.feedback?.downloadAfterRepair) return
  await update(id, {
    ...record,
    feedback: { ...record.feedback, downloadAfterRepair: false },
  }).catch(reportError)
}

export async function settleReadaloudRepair(
  dispatch: AppDispatch,
  args: BookKey,
  book: {
    readaloud?: { status: string; fingerprint: string | null } | null
    processingJob?: { status: string } | null
  },
  startedAt?: number,
) {
  const id = key(args)
  const record = records[id]
  const feedback = record?.feedback
  if (
    !record ||
    !feedback ||
    !isReadaloudRepairPending(feedback) ||
    settling.has(id)
  )
    return
  // A page poll that was already in flight when the POST completed can
  // still show the old file or failure; settle only from a fresh probe.
  if (
    feedback.confirmedAt !== undefined &&
    (startedAt === undefined || startedAt < feedback.confirmedAt)
  )
    return

  const repaired =
    book.readaloud?.status === "ALIGNED" &&
    book.readaloud.fingerprint !== feedback.fingerprint
      ? book.readaloud
      : null
  const active =
    book.processingJob?.status === "QUEUED" ||
    book.processingJob?.status === "RUNNING" ||
    book.processingJob?.status === "PAUSED"
  // A queued replacement can temporarily coexist with the old aligned file.
  if (
    active ||
    book.readaloud?.status === "QUEUED" ||
    book.readaloud?.status === "PROCESSING" ||
    book.readaloud?.status === "STOPPED"
  )
    return

  settling.add(id)
  try {
    if (repaired && feedback.downloadAfterRepair) {
      const localBook = await getBook(args.bookUuid)
      if (
        records[id]?.feedback?.downloadAfterRepair &&
        localBook?.serverUuid === args.serverUuid &&
        localBook.readaloud?.downloadStatus === "ERROR"
      ) {
        await dispatch(
          localApi.endpoints.downloadBook.initiate(
            {
              bookUuid: args.bookUuid,
              format: "readaloud",
            },
            { track: false },
          ),
        ).unwrap()
      }
    }
    stopWatching(id)
    await update(id, {
      ...records[id]!,
      feedback:
        repaired && feedback.outcome === "fixed"
          ? {
              ...feedback,
              outcome: "repaired",
              fingerprint: repaired.fingerprint,
            }
          : repaired || book.readaloud?.status === "ERROR"
            ? null
            : {
                ...feedback,
                outcome: "failed",
                message:
                  "Narration repair did not produce an updated read-along.",
              },
    })
  } catch (error) {
    reportError(error)
  } finally {
    settling.delete(id)
  }
}
