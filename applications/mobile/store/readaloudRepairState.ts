export type ReadaloudRepairReason = "device-error" | "sync-failed"

export type ReadaloudRepairResult = {
  outcome: "fixed" | "repairing" | "device" | "unavailable"
  message: string
}

export type ReadaloudRepairFeedback = {
  outcome:
    | ReadaloudRepairResult["outcome"]
    | "requesting"
    | "failed"
    | "repaired"
  reason: ReadaloudRepairReason
  fingerprint: string | null
  message: string
  downloadAfterRepair: boolean
  confirmedAt?: number
}

export type ReadaloudRepairRecord = {
  automaticAttempts: readonly (string | null)[]
  feedback: ReadaloudRepairFeedback | null
}

export const RETRY_NARRATION_SYNC_LABEL = "Retry narration sync"

export function narrationRetryErrorMessage(error: unknown) {
  if (error && typeof error === "object" && "data" in error) {
    const { data } = error
    if (
      data &&
      typeof data === "object" &&
      "message" in data &&
      typeof data.message === "string"
    ) {
      return data.message
    }
  }
  return "Could not retry narration sync. Try again."
}

export function claimAutomaticReadaloudRepair(
  record: ReadaloudRepairRecord,
  fingerprint: string | null,
): ReadaloudRepairRecord | null {
  if (record.automaticAttempts.includes(fingerprint)) return null
  return {
    ...record,
    automaticAttempts: [...record.automaticAttempts, fingerprint],
  }
}

export function isReadaloudRepairPending(
  feedback: ReadaloudRepairFeedback | null,
) {
  return feedback?.outcome === "repairing" || feedback?.outcome === "fixed"
}
