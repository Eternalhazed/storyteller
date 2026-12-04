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
