import { type RequestView } from "@storyteller/web/src/requests/http"
import type { ReaderSync } from "@storyteller/web/src/syncs"

type Stage = { label: string; percent?: number }

export type NarrationSyncProgress = {
  overall?: number | null
  stageLabel?: string | null
  etaSeconds?: number | null
}

export function formatNarrationSyncProgress(
  progress: NarrationSyncProgress | null | undefined,
): Stage {
  const { overall, stageLabel, etaSeconds } = progress ?? {}
  const percent =
    overall != null && Number.isFinite(overall)
      ? Math.round(Math.min(1, Math.max(0, overall)) * 100)
      : undefined
  const eta =
    etaSeconds != null && Number.isFinite(etaSeconds) && etaSeconds > 0
      ? `about ${Math.ceil(etaSeconds / 60)} min left`
      : null
  return {
    label: [
      percent === undefined
        ? "Syncing narration"
        : `Syncing narration ${percent}%`,
      stageLabel,
      eta,
    ]
      .filter(Boolean)
      .join(" · "),
    ...(percent !== undefined && { percent }),
  }
}

export function homeSyncStatus(
  status: ReaderSync["status"],
  progress: NarrationSyncProgress,
): Stage {
  switch (status) {
    case "queued":
      return { label: "Waiting to sync narration" }
    case "syncing":
      return formatNarrationSyncProgress(progress)
    case "paused":
      return { label: "Narration sync paused" }
    case "failed":
      return { label: "Narration sync failed" }
  }
}

export function homeRequestStatus({
  ebook,
  audio,
  sync,
}: Pick<RequestView, "ebook" | "audio"> & {
  sync: Pick<RequestView["sync"], "status"> & NarrationSyncProgress
}): Stage {
  if (sync.status === "done") return { label: "Read-along ready" }
  if (sync.status !== "none") return homeSyncStatus(sync.status, sync)

  if (ebook.status === "downloading" || audio.status === "downloading") {
    const progress =
      ebook.status === "downloading" && audio.status === "downloading"
        ? (ebook.progress + audio.progress) / 2
        : ebook.status === "downloading"
          ? ebook.progress
          : audio.progress
    const percent = Math.round(progress * 100)
    return { label: `Downloading ${percent}%`, percent }
  }
  if (ebook.status === "importing" || audio.status === "importing") {
    return { label: "Adding to your library" }
  }
  if (ebook.status === "choosing" || audio.status === "choosing") {
    return { label: "Release selection needed" }
  }
  if (ebook.status === "stalled" || audio.status === "stalled") {
    return { label: "Download stalled" }
  }
  if (ebook.status === "failed" || audio.status === "failed") {
    return { label: "Could not get a format" }
  }
  if (ebook.status === "ready") return { label: "Ready to read" }
  if (audio.status === "ready") return { label: "Ready to listen" }
  return { label: "Request pending" }
}
