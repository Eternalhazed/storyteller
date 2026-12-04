import { randomUUID } from "node:crypto"

import { normalizeText } from "@/catalog/normalize"
import {
  type SeriesSummary,
  type SeriesSummaryBook,
} from "@/catalog/seriesSummaryTypes"
import {
  type BookRequest,
  type BookRequestUpdate,
  countAutomaticSwitches,
  createBookRequest,
  getBookRequest,
  getBookRequestsForUser,
  getDisplacedDownloadHashes,
  hasWaitingBookRequests,
  updateBookRequest,
} from "@/database/bookRequests"
import { getSeries } from "@/database/series"
import { type UUID } from "@/uuid"

import {
  type AcquisitionAdapter,
  type ReleaseRef,
  AdapterError,
} from "./adapter"
import { downloadReservation, downloadsOverLimit } from "./downloadBudget"
import {
  findWorkInLibrary,
  getEditionNarrators,
  matchesRequestedWork,
} from "./library"
import {
  type RankingContext,
  isRecommendable,
  narratorMatches,
  rankReleases,
} from "./ranking"
import {
  type InspectedRelease,
  RequestError,
  getAutoReplaceStalled,
  inspectChosen,
  recordReleaseSwitch,
  requireRequestCollection,
  toChosenRelease,
} from "./service"
import { type ChosenWork, type Release, type RequestFormat } from "./types"

type ReleasePick =
  | { release: InspectedRelease; error?: never }
  | { release: null; error: string }

async function pickRelease(
  adapter: AcquisitionAdapter,
  format: RequestFormat,
  context: RankingContext,
  {
    preferred,
    accept,
  }: {
    preferred?: ReleaseRef | null
    accept?: (release: Release) => boolean
  } = {},
): Promise<ReleasePick> {
  let refusal: string | undefined
  const inspect = async (candidate: ReleaseRef) => {
    try {
      const fresh = await inspectChosen(adapter, candidate, context.work, true)
      return !accept || accept(fresh) ? fresh : null
    } catch (error) {
      if (error instanceof AdapterError && error.permanent) {
        refusal = error.message
        return null
      }
      if (error instanceof RequestError) return null
      throw error
    }
  }
  if (preferred) {
    const release = await inspect(preferred)
    if (release) return { release }
  }
  let candidates: Release[]
  try {
    candidates = await adapter.search(context.work, format)
  } catch (error) {
    if (!(error instanceof AdapterError && error.permanent)) throw error
    return { release: null, error: error.message }
  }
  for (const candidate of rankReleases(candidates, format, context)) {
    if (!isRecommendable(candidate) || (accept && !accept(candidate))) continue
    if (preferred?.source === candidate.source && preferred.id === candidate.id)
      continue
    const release = await inspect(candidate)
    if (release) return { release }
  }
  return {
    release: null,
    error: refusal ?? "No suitable release is being shared; pick a version",
  }
}

function selectedHashes(
  ebook: InspectedRelease | null,
  audio: InspectedRelease | null,
): string[] {
  const hashes: string[] = []
  if (ebook) hashes.push(ebook.infohash)
  if (audio) hashes.push(audio.infohash)
  return hashes
}

async function alreadyRequested(
  userId: UUID,
  work: ChosenWork,
): Promise<boolean> {
  const requests = await getBookRequestsForUser(userId, { open: true })
  return requests.some(({ chosenWork }) =>
    matchesRequestedWork(work, chosenWork),
  )
}

/** Request a catalog book using the series summary projected for this reader. */
export async function requestCatalogWork(
  userId: UUID,
  series: Pick<SeriesSummary, "uuid" | "copies">,
  book: SeriesSummaryBook,
  adapter: AcquisitionAdapter,
  {
    kind = "gap",
    now = Date.now(),
  }: { kind?: "gap" | "successor"; now?: number } = {},
): Promise<
  { request: BookRequest } | { reason: "owned" | "requested" | "unreleased" }
> {
  const { work, position } = book
  if (!book.released) return { reason: "unreleased" }
  if (
    Object.values(series.copies).includes(position) ||
    (await findWorkInLibrary(work, userId)).length
  ) {
    return { reason: "owned" }
  }
  if (await alreadyRequested(userId, work)) return { reason: "requested" }
  const collectionUuid = await requireRequestCollection(userId)
  const context = {
    work,
    editionNarrators: await getEditionNarrators(userId, series.uuid),
  }
  const [
    { release: ebook, error: ebookError },
    { release: audio, error: audioError },
  ] = await Promise.all([
    pickRelease(adapter, "ebook", context),
    pickRelease(adapter, "audio", context),
  ])
  const hashes = selectedHashes(ebook, audio)

  await downloadReservation.lock()
  try {
    // Concurrent batches or automation may have requested this work during search.
    if (await alreadyRequested(userId, work)) return { reason: "requested" }
    const waiting =
      hashes.length > 0 &&
      ((await hasWaitingBookRequests()) ||
        (await downloadsOverLimit(hashes, now)) !== null)
    const status = waiting ? "waiting" : "downloading"
    const request = await createBookRequest(
      {
        userId,
        collectionUuid,
        kind,
        input: {
          seriesUuid: series.uuid,
          seriesName: work.series.name,
          position,
        },
        chosenWork: work,
        bookUuid: randomUUID(),
        ebookStatus: ebook ? status : "choosing",
        ebookRelease: ebook && toChosenRelease(ebook),
        ebookInfohash: ebook?.infohash ?? null,
        ebookError: ebookError ?? null,
        audioStatus: audio ? status : "choosing",
        audioRelease: audio && toChosenRelease(audio),
        audioInfohash: audio?.infohash ?? null,
        audioError: audioError ?? null,
      },
      waiting
        ? { kind: "waiting", message: "Waiting for a download slot" }
        : !ebook || !audio
          ? {
              kind: "requested",
              message: `Requested ${work.title}; choose a version for ${!ebook && !audio ? "the ebook and audiobook" : ebook ? "the audiobook" : "the ebook"}`,
            }
          : { kind: "requested", message: `Requested ${work.title}` },
    )
    return { request }
  } finally {
    downloadReservation.unlock()
  }
}

function waitingPatch(
  format: RequestFormat,
  { release, error }: ReleasePick,
  overLimit: boolean,
): BookRequestUpdate {
  const status = release ? (overLimit ? "waiting" : "downloading") : "choosing"
  const chosen = release && toChosenRelease(release)
  return format === "ebook"
    ? {
        ebookStatus: status,
        ebookRelease: chosen,
        ebookInfohash: release?.infohash ?? null,
        ebookError: error ?? null,
      }
    : {
        audioStatus: status,
        audioRelease: chosen,
        audioInfohash: release?.infohash ?? null,
        audioError: error ?? null,
      }
}

/** Inspect the queued pair again before reserving its slots. */
export async function startWaitingRequest(
  request: BookRequest,
  adapter: AcquisitionAdapter,
  now: number,
): Promise<BookRequest> {
  const ebookWaiting = request.ebookStatus === "waiting"
  const audioWaiting = request.audioStatus === "waiting"
  const queuedHashes: string[] = []
  if (ebookWaiting && request.ebookInfohash)
    queuedHashes.push(request.ebookInfohash)
  if (audioWaiting && request.audioInfohash)
    queuedHashes.push(request.audioInfohash)
  if ((await downloadsOverLimit(queuedHashes, now)) !== null) return request

  const context = {
    work: request.chosenWork,
    editionNarrators: await getEditionNarrators(
      request.userId,
      request.input.seriesUuid,
    ),
  }
  const [ebook, audio] = await Promise.all([
    ebookWaiting
      ? pickRelease(adapter, "ebook", context, {
          preferred: request.ebookRelease,
        })
      : null,
    audioWaiting
      ? pickRelease(adapter, "audio", context, {
          preferred: request.audioRelease,
        })
      : null,
  ])
  await downloadReservation.lock()
  try {
    const current = await getBookRequest(request.uuid)
    if (
      !current ||
      current.closedAt ||
      current.ebookStatus !== request.ebookStatus ||
      current.audioStatus !== request.audioStatus
    ) {
      return current ?? request
    }
    const overLimit =
      (await downloadsOverLimit(
        selectedHashes(ebook?.release ?? null, audio?.release ?? null),
        now,
      )) !== null
    const refused = [ebook?.error, audio?.error].filter(Boolean).join("; ")
    return await updateBookRequest(
      request.uuid,
      {
        ...(ebook && waitingPatch("ebook", ebook, overLimit)),
        ...(audio && waitingPatch("audio", audio, overLimit)),
      },
      refused
        ? { kind: "choosing", message: refused }
        : overLimit
          ? undefined
          : { kind: "download-slot", message: "Download slot available" },
    )
  } finally {
    downloadReservation.unlock()
  }
}

const MAX_AUTOMATIC_SWITCHES = 2

export async function replaceStalledRelease(
  request: BookRequest,
  format: RequestFormat,
  adapter: AcquisitionAdapter,
  now: number,
): Promise<BookRequest | "retry" | null> {
  const previous = request[`${format}Release`]
  const previousHash = request[`${format}Infohash`]
  const userId = request.userId
  if (!previous || !previousHash || !(await getAutoReplaceStalled(userId)))
    return null
  if (
    (await countAutomaticSwitches(request.uuid, format)) >=
    MAX_AUTOMATIC_SWITCHES
  )
    return null

  const work = request.chosenWork
  let seriesUuid = request.input.seriesUuid
  if (format === "audio" && !seriesUuid && work.series?.name) {
    const name = normalizeText(work.series.name)
    seriesUuid = (await getSeries(userId)).find(
      (series) => normalizeText(series.name) === name,
    )?.uuid
  }
  const editionNarrators =
    format === "audio" ? await getEditionNarrators(userId, seriesUuid) : []
  const requiredNarrators = editionNarrators.filter((name) =>
    narratorMatches(previous, [name]),
  )
  const retired = new Set(
    (await getDisplacedDownloadHashes(request.uuid, format)).map(
      ({ infohash }) => infohash,
    ),
  )
  retired.add(previousHash)
  const { release: replacement } = await pickRelease(
    adapter,
    format,
    { work, editionNarrators },
    {
      accept: (release) =>
        !(release.id === previous.id && release.source === previous.source) &&
        (!release.infohash || !retired.has(release.infohash)) &&
        (previous.facts.abridged?.value !== false ||
          release.facts.abridged?.value === false) &&
        (!requiredNarrators.length ||
          narratorMatches(release, requiredNarrators)),
    },
  )
  if (!replacement) return null

  await downloadReservation.lock()
  try {
    const current = await getBookRequest(request.uuid)
    if (
      !current ||
      current.closedAt ||
      !["downloading", "stalled"].includes(current[`${format}Status`]) ||
      current[`${format}Infohash`] !== previousHash ||
      !(await getAutoReplaceStalled(userId))
    ) {
      return null
    }
    if ((await downloadsOverLimit([replacement.infohash], now)) !== null)
      return "retry"
    return await recordReleaseSwitch(current, format, replacement, {
      kind: `${format}-auto-switched`,
      message: "Switched to another version: no one was sharing the first",
    })
  } finally {
    downloadReservation.unlock()
  }
}
