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

/** What a card says about a book only one of whose formats can be fetched. */
export function availabilityLine(available: RequestFormat): string {
  return available === "audio"
    ? "Audiobook available · no EPUB yet"
    : "Ebook available · no audiobook yet"
}

/**
 * What a release search found for the formats in scope. A recommendation is
 * not found only when no format has a usable release; otherwise the line
 * names the format that can be fetched now. A missing format is `unsure` when
 * a collection that may hold it could not be opened.
 */
export function formatAvailability(
  formats: readonly RequestFormat[],
  usable: (format: RequestFormat) => boolean,
  unopened: (format: RequestFormat) => boolean,
): {
  missing: RequestFormat[]
  unsure: RequestFormat[]
  notFound: boolean
  /** The one format found, when another in scope was not. */
  available: RequestFormat | null
  line: string | null
} {
  const missing = formats.filter((format) => !usable(format))
  const notFound = missing.length > 0 && missing.length === formats.length
  const available =
    !notFound && missing.length
      ? (formats.find((format) => !missing.includes(format)) ?? null)
      : null
  const unsure = missing.filter(unopened)
  return {
    missing,
    unsure,
    notFound,
    available,
    line: available && !unsure.length ? availabilityLine(available) : null,
  }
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
    case "stalled":
      return { label: `${label} download stalled` }
    case "failed":
      return { label: `Couldn't get the ${label.toLowerCase()}` }
    case "ready":
    case "none":
      return null
  }
}

/** Why a format is held up, in the server's words where they help. */
function describeProblem(
  format: RequestFormat,
  { status, error }: FormatView,
): string | null {
  if (!error) return null
  const label = REQUEST_FORMAT_LABEL[format]
  switch (status) {
    case "failed":
    case "choosing":
    case "stalled":
      return error.startsWith(`${label}: `) ? error : `${label}: ${error}`
    // These are retried, and the raw reason is for whoever runs the server.
    case "importing":
      return `${label}: couldn’t be added to your library yet. The server keeps trying.`
    case "downloading":
      return `${label}: the download source isn’t answering. The server keeps trying.`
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

  if (ebook.status === "downloading" && audio.status === "downloading") {
    const percent = Math.round(((ebook.progress + audio.progress) / 2) * 100)
    return { label: `Downloading ${percent}%`, percent }
  }

  const ebookStatus = describeFormat("ebook", ebook)
  const audioStatus = describeFormat("audio", audio)
  if (ebookStatus && audioStatus) {
    const percent = ebookStatus.percent ?? audioStatus.percent
    return {
      label: `${ebookStatus.label} · ${audioStatus.label}`,
      ...(percent !== undefined && { percent }),
    }
  }
  return (
    ebookStatus ??
    audioStatus ?? {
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
  closedAt,
}: Pick<
  RequestView,
  "kind" | "work" | "ebook" | "audio" | "sync" | "complete" | "closedAt"
>) {
  if (closedAt && !complete) {
    return {
      title: work.title,
      status: "Closed",
      problem: null,
      primary: null,
      pick: [] as RequestFormat[],
      retrySync: false,
      dismissOnOpen: false,
    }
  }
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

  const problem = [
    describeProblem("ebook", ebook),
    describeProblem("audio", audio),
  ]
    .filter(Boolean)
    .join("\n")

  return {
    title: work.title,
    status,
    problem: problem || null,
    ...(percent !== undefined && { percent }),
    primary,
    pick,
    retrySync: sync.status === "failed",
    dismissOnOpen: !closedAt && primary !== null && complete === true,
  }
}
