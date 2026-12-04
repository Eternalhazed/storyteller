import type {
  BookDownloadActivity,
  DownloadFormat,
} from "@/store/downloadLifecycle"
import {
  RETRY_NARRATION_SYNC_LABEL,
  type ReadaloudRepairFeedback,
} from "@/store/readaloudRepairState"

import {
  formatNarrationSyncProgress,
  type NarrationSyncProgress,
} from "./homeRequestStatus"

type FormatDownload = {
  downloadStatus:
    | "NONE"
    | "PAUSED"
    | "DOWNLOADING"
    | "ERROR"
    | "DOWNLOADED"
    | "QUEUED"
  downloadProgress: number
}

type DownloadBook = {
  uuid: string
  serverUuid: string | null
  ebook?: FormatDownload | null
  audiobook?: FormatDownload | null
  readaloud?: (FormatDownload & { status: string }) | null
}

export type BookDownloadState = {
  status:
    | "download"
    | "queued"
    | "downloading"
    | "preparing"
    | "cancelling"
    | "downloaded"
    | "failed"
    | "not-synced"
    | "sync-queued"
    | "sync-running"
    | "sync-paused"
    | "sync-failed"
    | "repairing"
  label: string
  action:
    | "download"
    | "retry"
    | "cancel"
    | "remove"
    | "repair"
    | "cancel-repair"
    | null
  actionLabel: string | null
  canResume?: boolean
  progress: number | null
  detail?: string
}

export const DOWNLOAD_FORMAT_LABEL: Record<DownloadFormat, string> = {
  ebook: "Ebook",
  audiobook: "Audiobook",
  readaloud: "Readaloud",
}

export function getBookDownloadState(
  book: DownloadBook,
  format: DownloadFormat,
  activity: BookDownloadActivity | null,
): BookDownloadState {
  const download = book[format]
  const active =
    activity?.bookUuid === book.uuid && activity.format === format
      ? activity
      : null
  const includedInReadaloud =
    format !== "readaloud" && book.readaloud?.downloadStatus === "DOWNLOADED"
  const canDownload =
    !!book.serverUuid &&
    !!download &&
    (format !== "readaloud" || book.readaloud?.status === "ALIGNED") &&
    !includedInReadaloud
  const progress =
    download && Number.isFinite(download.downloadProgress)
      ? Math.max(0, Math.min(100, Math.round(download.downloadProgress)))
      : 0

  if (active?.phase === "preparing") {
    return {
      status: "preparing",
      label: "Preparing",
      action: null,
      actionLabel: null,
      progress: null,
    }
  }
  if (active?.phase === "cancelling") {
    return {
      status: "cancelling",
      label: "Cancelling…",
      action: null,
      actionLabel: null,
      progress: null,
    }
  }
  if (active?.phase === "downloading") {
    return {
      status: "downloading",
      label: `Downloading ${progress}%`,
      action: "cancel",
      actionLabel: "Cancel download",
      progress,
    }
  }
  if (download?.downloadStatus === "DOWNLOADED") {
    return {
      status: "downloaded",
      label: "Available offline",
      action: "remove",
      actionLabel: book.serverUuid ? "Remove from device" : "Delete local book",
      progress: null,
    }
  }
  if (
    download?.downloadStatus === "QUEUED" ||
    download?.downloadStatus === "DOWNLOADING" ||
    download?.downloadStatus === "PAUSED"
  ) {
    // Pending records survive a restart, but native transfer tasks do not.
    return {
      status: "queued",
      label: "Queued",
      action: "cancel",
      actionLabel: "Cancel download",
      canResume: !activity && canDownload,
      progress: null,
    }
  }
  if (download?.downloadStatus === "ERROR") {
    return {
      status: "failed",
      label: "Failed",
      action: canDownload ? "retry" : null,
      actionLabel: canDownload ? "Try again" : null,
      progress: null,
    }
  }
  return {
    status: "download",
    label: canDownload
      ? "Download"
      : includedInReadaloud
        ? "Included in readaloud"
        : "Not available",
    action: canDownload ? "download" : null,
    actionLabel: canDownload ? "Download" : null,
    progress: null,
  }
}

type ServerNarration = {
  ebook: { missing: boolean; filepath: string | null } | null
  audiobook: { missing: boolean; filepath: string | null } | null
  readaloud: {
    status: string
    queuePosition: number | null
    fingerprint: string | null
  } | null
  processingJob:
    | (NarrationSyncProgress & {
        status: string
        position: number
        error: string | null
      })
    | null
  legacySync?: NarrationSyncProgress | null
}

export function getReadaloudSyncPhase(
  readaloudStatus: string | undefined,
  jobStatus?: string | undefined,
) {
  if (jobStatus === "PAUSED") return "sync-paused"
  if (jobStatus === "QUEUED") return "sync-queued"
  if (jobStatus === "RUNNING") return "sync-running"
  switch (readaloudStatus) {
    case "ALIGNED":
      return "aligned"
    case "QUEUED":
      return "sync-queued"
    case "PROCESSING":
      return "sync-running"
    case "STOPPED":
      return "sync-paused"
    case "ERROR":
      return "sync-failed"
    default:
      return "not-synced"
  }
}

export function getReadaloudRowState(
  book: DownloadBook,
  server: ServerNarration | undefined,
  activity: BookDownloadActivity | null,
  repair: ReadaloudRepairFeedback | null,
): BookDownloadState | null {
  const hasPair = server
    ? !!(
        server.ebook?.filepath &&
        !server.ebook.missing &&
        server.audiobook?.filepath &&
        !server.audiobook.missing
      )
    : !!(book.ebook && book.audiobook)
  const readaloud = server?.readaloud
  const job = server?.processingJob
  if (!book.readaloud && !readaloud && !(book.serverUuid && (hasPair || job)))
    return null

  const phase = getReadaloudSyncPhase(
    server ? readaloud?.status : book.readaloud?.status,
    job?.status,
  )
  const running =
    phase === "sync-running"
      ? formatNarrationSyncProgress(job ?? server?.legacySync)
      : null
  const row: BookDownloadState = {
    status: "not-synced",
    label: "Not synced",
    action: null,
    actionLabel: null,
    progress: null,
  }
  if (
    repair?.outcome === "requesting" ||
    repair?.outcome === "fixed" ||
    (repair?.outcome === "repairing" && phase !== "sync-paused")
  ) {
    return {
      ...row,
      status: "repairing",
      label: running?.label ?? "Repairing narration",
      ...(repair.outcome !== "requesting" && { detail: repair.message }),
      progress: running?.percent ?? null,
      action: repair.downloadAfterRepair ? "cancel-repair" : null,
      actionLabel: repair.downloadAfterRepair
        ? "Cancel automatic download"
        : null,
    }
  }
  const feedback =
    repair &&
    (!server ||
      repair.fingerprint === null ||
      repair.fingerprint === (readaloud?.fingerprint ?? null))
      ? repair
      : null
  if (phase === "sync-paused") {
    return {
      ...row,
      status: phase,
      label: "Paused",
      ...(feedback?.outcome === "repairing" && { detail: feedback.message }),
      action:
        repair?.outcome === "repairing" && repair.downloadAfterRepair
          ? "cancel-repair"
          : null,
      actionLabel:
        repair?.outcome === "repairing" && repair.downloadAfterRepair
          ? "Cancel automatic download"
          : null,
    }
  }
  if (phase === "sync-queued") {
    const position = job?.position ?? readaloud?.queuePosition
    return {
      ...row,
      status: phase,
      label:
        position != null && position >= 0
          ? `Waiting in queue · position ${position + 1}`
          : "Waiting in queue",
    }
  }
  if (running) {
    return {
      ...row,
      status: "sync-running",
      label: running.label,
      progress: running.percent ?? null,
    }
  }
  const exhausted =
    feedback?.outcome === "unavailable" && feedback.reason === "sync-failed"
  if (phase === "sync-failed") {
    const error = job?.error?.replace(/\s+/g, " ").trim()
    const shortened =
      error &&
      (error.length > 180 ? `${error.slice(0, 179).trimEnd()}…` : error)
    const detail = [
      shortened,
      feedback?.outcome === "repaired" ? null : feedback?.message,
    ]
      .filter(Boolean)
      .join(" ")
    const canRetry = !!book.serverUuid && !exhausted
    return {
      ...row,
      status: phase,
      label: "Sync failed",
      ...(detail && { detail }),
      action: canRetry ? "repair" : null,
      actionLabel: canRetry ? RETRY_NARRATION_SYNC_LABEL : null,
    }
  }
  if (phase === "aligned") {
    const state = getBookDownloadState(
      {
        ...book,
        readaloud: {
          downloadProgress: 0,
          downloadStatus: "NONE",
          ...book.readaloud,
          status: "ALIGNED",
        },
      },
      "readaloud",
      activity,
    )
    const aligned =
      state.status === "downloaded"
        ? { ...state, label: "On this device" }
        : state
    if (!feedback) return aligned
    if (feedback.outcome === "repaired" && state.status !== "downloaded")
      return { ...aligned, detail: feedback.message }
    if (
      feedback.outcome === "device" ||
      feedback.outcome === "unavailable" ||
      feedback.outcome === "failed"
    ) {
      if (state.status !== "failed") {
        return feedback.reason === "sync-failed"
          ? { ...aligned, detail: feedback.message }
          : aligned
      }
      const canRetry = feedback.outcome !== "device" && !exhausted
      return {
        ...state,
        label: feedback.message,
        action: canRetry ? "repair" : null,
        actionLabel: canRetry ? RETRY_NARRATION_SYNC_LABEL : null,
      }
    }
    return aligned
  }
  return row
}
