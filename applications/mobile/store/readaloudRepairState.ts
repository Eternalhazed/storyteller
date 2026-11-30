export type ReadaloudRepairReason = "device-error" | "sync-failed"

export type ReadaloudRepairResult = {
  outcome: "fixed" | "repairing" | "device" | "unavailable"
  message: string
}

export type ReadaloudRepairFeedback = {
  outcome: ReadaloudRepairResult["outcome"] | "requesting" | "failed"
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

export const DEVICE_NARRATION_ERROR =
  "This device couldn't read the narration. Your ebook and audiobook still work."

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
