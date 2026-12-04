import {
  type FormatView,
  type RequestView,
} from "@storyteller/web/src/requests/http"
import { type RequestFormat } from "@storyteller/web/src/requests/types"

import { homeSyncStatus } from "@/components/homeRequestStatus"

export const REQUEST_FORMAT_LABEL: Record<RequestFormat, string> = {
  ebook: "Ebook",
  audio: "Audiobook",
}

export function canPickRequestRelease(status: FormatView["status"]) {
  return status === "choosing" || status === "stalled" || status === "failed"
}

type Status = { label: string; percent?: number }

function describeFormat(
  format: RequestFormat,
  view: FormatView,
): Status | null {
  const label = REQUEST_FORMAT_LABEL[format]
  switch (view.status) {
    case "downloading": {
      const percent = Math.round(view.progress * 100)
      return {
        label: `Downloading ${label.toLowerCase()} ${percent}%`,
        percent,
      }
    }
    case "importing":
      return { label: `Adding ${label.toLowerCase()} to your library` }
    case "choosing":
      return { label: `${label} needs your pick` }
    case "waiting":
      return { label: `${label} waiting for a download slot` }
    case "stalled":
      return { label: `${label} download stalled` }
    case "failed":
      return { label: `Couldn't get the ${label.toLowerCase()}` }
    case "ready":
    case "none":
      return null
  }
}

function describeRequestStatus(
  ebook: FormatView,
  audio: FormatView,
  sync: RequestView["sync"],
  ebookReady: boolean,
  audioReady: boolean,
): Status {
  if (sync.status === "done") return { label: "Read-along ready" }
  if (sync.status !== "none") return homeSyncStatus(sync.status, sync)

  if (ebook.status === "waiting" && audio.status === "waiting")
    return { label: "Waiting for a download slot" }

  if (ebook.status === "downloading" && audio.status === "downloading") {
    const percent = Math.round(((ebook.progress + audio.progress) / 2) * 100)
    return { label: `Downloading ${percent}%`, percent }
  }

  const ebookStatus = describeFormat("ebook", ebook)
  const audioStatus = describeFormat("audio", audio)
  // Show work the reader can act on (or progress that is already moving)
  // ahead of a format the server will start by itself.
  const ebookWaiting = ebook.status === "waiting"
  const first = ebookWaiting ? audioStatus : ebookStatus
  const second = ebookWaiting ? ebookStatus : audioStatus
  if (first && second) {
    const percent = first.percent ?? second.percent
    return {
      label: `${first.label} · ${second.label}`,
      ...(percent !== undefined && { percent }),
    }
  }
  return (
    first ??
    second ?? {
      label: ebookReady
        ? "Ready to read"
        : audioReady
          ? "Ready to listen"
          : "Request pending",
    }
  )
}

export function getRequestCard({
  kind,
  work,
  ebook,
  audio,
  sync,
  complete,
}: Pick<
  RequestView,
  "kind" | "work" | "ebook" | "audio" | "sync" | "complete"
>) {
  // An unrequested format is already on the shelf when adding the other.
  const addingFormat = kind === "add_format"
  const ebookReady =
    ebook.status === "ready" || (addingFormat && ebook.status === "none")
  const audioReady =
    audio.status === "ready" || (addingFormat && audio.status === "none")
  const primary =
    sync.status === "done"
      ? "Open read-along"
      : ebookReady
        ? "Read ebook now"
        : audioReady
          ? "Listen now"
          : null

  const { label: status, percent } = describeRequestStatus(
    ebook,
    audio,
    sync,
    ebookReady,
    audioReady,
  )
  const pick: RequestFormat[] = []
  if (canPickRequestRelease(ebook.status)) pick.push("ebook")
  if (canPickRequestRelease(audio.status)) pick.push("audio")

  return {
    title: work.title,
    status,
    ...(percent !== undefined && { percent }),
    primary,
    pick,
    retrySync: sync.status === "failed",
    dismissOnOpen: primary !== null && complete === true,
  }
}
