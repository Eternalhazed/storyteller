import { File } from "expo-file-system"

import {
  type BookWithRelations,
  getBook,
  getOverlayClipsForBook,
  getPositionsForBook,
  removeBookDownloads,
} from "@/database/books"
import { db } from "@/database/db"
import { describeError } from "@/describeError"
import { logger } from "@/logger"
import {
  Storyteller,
  buildAudiobookLocator,
  getClip,
  getPositions,
  loadTracks,
  openPublication,
} from "@/modules/readium"
import {
  type ReadiumClip,
  type ReadiumLocator,
  type StorytellerTrack,
} from "@/modules/readium/src/Readium.types"
import { type AppDispatch } from "@/store/appState"
import {
  type BookFormat,
  matchesBookFormat,
  runBookOperation,
} from "@/store/bookOperations"
import { stopBookPlayback } from "@/store/bookPlayback"
import { downloadLifecycle } from "@/store/downloadLifecycle"
import { localApi } from "@/store/localApi"
import {
  firstClipInResource,
  isStandaloneAudiobookLocator,
  nearestClipToResource,
  normalizeResourceHref,
  positionForProgression,
} from "@/store/locatorFormat"
import {
  deleteLocalBookFiles,
  getLocalBookExtractedUrl,
  getLocalBookFileUrl,
} from "@/store/persistence/files"
import { recordRecentPosition } from "@/store/recentPositions"
import { getPlaybackRateFromAudioPreferences } from "@/store/selectors/bookshelfSelectors"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"
import { holdsPlayerPosition } from "@/store/slices/passageSlice"
import { generateTracks } from "@/store/tracks"

import { startAppListening } from "./listenerMiddleware"

const superseded = Symbol("book open superseded")

// A failed open still needs to retry the original checkpoint or requested
// resume, even though Redux now describes the failed destination.
type Handoff = {
  target: BookFormat
  source: BookFormat | undefined
  resume: boolean | "pending"
}
const handoffs = new WeakMap<AppDispatch, Handoff>()

function rememberOpen(
  target: BookFormat,
  book: BookWithRelations,
  locator: ReadiumLocator,
) {
  void recordRecentPosition(
    target,
    locator,
    "opened",
    book.position?.timestamp,
    book,
  ).catch((error: unknown) => logger.error(describeError(error)))
}

async function removeSupersededDownloads(
  target: BookFormat,
  dispatch: AppDispatch,
  canRemove: () => boolean,
) {
  // A parsed download is not proof that native loading/seeking works. Retain
  // the standalone formats (and their resume point) until the Read-along opens.
  const book = await getBook(target.bookUuid)
  // Never retire locally imported editions: they may be the only copy.
  if (!book?.serverUuid || book.readaloud?.downloadStatus !== "DOWNLOADED")
    return
  for (const format of ["ebook", "audiobook"] as const) {
    if (book[format]?.downloadStatus !== "DOWNLOADED") continue
    try {
      await downloadLifecycle.withRemoval(
        { bookUuid: target.bookUuid, format },
        async () => {
          if (!canRemove()) return
          await removeBookDownloads(target.bookUuid, format)
          await deleteLocalBookFiles(target.bookUuid, format)
        },
      )
    } catch (error) {
      logger.error(describeError(error))
    }
  }
  dispatch(
    localApi.util.invalidateTags([{ type: "Books", id: target.bookUuid }]),
  )
}

startAppListening({
  actionCreator: bookshelfSlice.actions.bookOpened,
  effect: async ({ payload, meta }, listenerApi) => {
    const { bookUuid, format, resumePlayback } = payload
    const { attempt } = meta
    const previous = listenerApi.getOriginalState()
    const { dispatch, getState } = listenerApi
    const ownsAttempt = () => getState().bookshelf.bookOpen?.attempt === attempt
    const ensureCurrent = () => {
      if (!ownsAttempt() || getState().bookshelf.bookOpen?.phase !== "opening")
        throw superseded
    }
    const requested = getState().bookshelf.bookOpen
    dispatch(
      localApi.endpoints.refreshBookXray.initiate(
        { bookUuid },
        { track: false },
      ),
    )
    dispatch(
      localApi.endpoints.refreshBookMaps.initiate(
        { bookUuid },
        { track: false },
      ),
    )

    if (!ownsAttempt()) {
      if (requested?.phase === "ready") {
        const book = await getBook(bookUuid)
        if (book?.position && getState().bookshelf.bookOpen === requested) {
          rememberOpen(payload, book, book.position.locator)
        }
      }
      return
    }

    await runBookOperation(async () => {
      let loadingAudio = false
      try {
        const oldOpen = previous.bookshelf.bookOpen
        const pending = handoffs.get(dispatch)
        const previousTarget =
          oldOpen?.phase === "ready" ? oldOpen : pending?.source
        const nav = previous.passage.navigation
        const preview =
          nav &&
          previousTarget &&
          matchesBookFormat(nav.context, previousTarget) &&
          holdsPlayerPosition(nav)
        const source = preview ? undefined : previousTarget
        const handoff: Handoff | undefined =
          pending && matchesBookFormat(payload, pending.target)
            ? pending
            : source &&
                source.bookUuid === bookUuid &&
                source.format !== "ebook"
              ? {
                  target: payload,
                  source,
                  resume:
                    resumePlayback &&
                    source.format === "audiobook" &&
                    format === "readaloud"
                      ? "pending"
                      : false,
                }
              : undefined
        if (handoff) handoffs.set(dispatch, handoff)
        else handoffs.delete(dispatch)
        if (handoff?.resume === "pending") {
          handoff.resume = await Storyteller.getIsPlaying()
        }
        // Even a superseded request may be the first one responsible for
        // checkpointing the previously open native player.
        await stopBookPlayback(
          dispatch,
          localApi.endpoints.updatePosition,
          source,
          !!handoff?.source,
        )
        if (handoff) handoff.source = undefined
        ensureCurrent()

        const book = await getBook(bookUuid)
        ensureCurrent()
        if (!book)
          throw new Error("This book is not available for the current reader.")
        if (book[format]?.downloadStatus !== "DOWNLOADED") {
          throw new Error("This format is not downloaded on this device.")
        }

        let clips: ReadiumClip[] = []
        let positions: ReadiumLocator[] | null = null
        let locator = book.position?.locator
        const directory = getLocalBookExtractedUrl(bookUuid, format)
        if (format !== "audiobook") {
          if (!new File(directory, "META-INF", "container.xml").exists) {
            throw new Error("The downloaded book is missing its EPUB files.")
          }
          const storedClips =
            format === "readaloud"
              ? await getOverlayClipsForBook(bookUuid)
              : null
          ensureCurrent()
          await openPublication(
            bookUuid,
            directory,
            storedClips?.length ? storedClips : undefined,
          )
          ensureCurrent()
          positions = await getPositionsForBook(bookUuid, format)
          if (!positions?.length) positions = await getPositions(bookUuid)
          ensureCurrent()
          if (!positions.length)
            throw new Error("The book has no readable text positions.")

          if (format === "readaloud") {
            clips = await Storyteller.getOverlayClips(bookUuid)
            ensureCurrent()
            if (!clips.length)
              throw new Error("The read-along has no synchronized narration.")
            if (!storedClips?.length) {
              await db
                .updateTable("readaloud")
                .set({
                  clips: JSON.stringify(clips) as unknown as ReadiumClip[],
                })
                .where("bookUuid", "=", bookUuid)
                .execute()
            }
          }
          if (!locator) {
            locator = positions[0]!
          } else {
            const resource = normalizeResourceHref(locator.href)
            const standalone = isStandaloneAudiobookLocator(locator)
            if (
              standalone ||
              !positions.some(
                ({ href }) => normalizeResourceHref(href) === resource,
              )
            ) {
              const progression = locator.locations?.totalProgression
              if (
                format === "readaloud" &&
                standalone &&
                (progression == null ||
                  !Number.isFinite(progression) ||
                  progression < 0 ||
                  progression > 1)
              ) {
                throw new Error(
                  "Could not convert the saved audiobook position.",
                )
              }
              locator =
                positionForProgression(positions, progression) ?? positions[0]!
            }
          }
        }

        if (
          format !== "audiobook" &&
          locator &&
          !new File(getLocalBookFileUrl(bookUuid, format, locator.href)).exists
        ) {
          throw new Error("The downloaded book is missing the saved chapter.")
        }

        let tracks: StorytellerTrack[] = []
        let trackIndex = 0
        let position = 0
        if (format !== "ebook") {
          tracks = await generateTracks(book, format)
          ensureCurrent()
          if (!tracks.length)
            throw new Error("This download has no playable audio tracks.")
          if (format === "readaloud") {
            const trackHrefs = new Set(tracks.map((track) => track.relativeUri))
            if (clips.some((clip) => !trackHrefs.has(clip.relativeUrl))) {
              throw new Error(
                "This read-along has narration clips without matching audio tracks.",
              )
            }
          }

          let clip: { relativeUrl: string; start: number } | null = null
          if (locator) {
            try {
              clip = await getClip(book, format, locator, positions)
            } catch (error) {
              // A stale locator can be resolved to a nearby playable resource.
              logger.debug(describeError(error))
            }
            clip ??=
              firstClipInResource(clips, locator.href) ??
              nearestClipToResource(clips, positions, locator.href)
          }
          ensureCurrent()
          if (clip) {
            const { relativeUrl, start } = clip
            trackIndex = tracks.findIndex(
              (track) => track.relativeUri === relativeUrl,
            )
            if (trackIndex < 0 || !Number.isFinite(start) || start < 0) {
              throw new Error(
                "The saved position refers to an unavailable audio clip.",
              )
            }
            position = start
            if (format === "audiobook") {
              const { duration } = tracks[trackIndex]!
              if (start > duration + 0.001) {
                throw new Error(
                  "The saved position is outside its audio track.",
                )
              }
              // Native positions are rounded to milliseconds.
              position = Math.min(start, duration)
            }
          } else if (format === "readaloud") {
            throw new Error("The saved position has no synchronized narration.")
          }
          const track = tracks[trackIndex]!
          if (!new File(track.uri).exists) {
            throw new Error("The downloaded book is missing audio files.")
          }
          const prefs = await dispatch(
            localApi.endpoints.getBookPreferences.initiate(
              { uuid: bookUuid },
              { subscribe: false },
            ),
          ).unwrap()
          ensureCurrent()
          loadingAudio = true
          await loadTracks(tracks, { attempt, format })
          ensureCurrent()
          await Storyteller.setRate(
            getPlaybackRateFromAudioPreferences(
              prefs.audio,
              getState().bookshelf.playbackSpeedContext,
            ),
          )
          ensureCurrent()
          await Storyteller.seekTo(track.relativeUri, position, true)
          // MediaController can acknowledge a no-op seek. Observe the position
          // before reporting ready or retiring the standalone fallback.
          for (let check = 0; ; check++) {
            ensureCurrent()
            const loaded = await Storyteller.getCurrentTrack()
            const seconds = await Storyteller.getPosition()
            ensureCurrent()
            if (
              loaded?.bookUuid === bookUuid &&
              loaded.uri === track.uri &&
              loaded.relativeUri === track.relativeUri &&
              Math.abs(seconds - position) < 0.5
            )
              break
            if (check === 11)
              throw new Error("The player did not reach the saved position.")
            await listenerApi.delay(80)
          }
          if (format === "audiobook")
            locator = buildAudiobookLocator(tracks, track, position)
        }

        if (!locator) throw new Error("Could not resolve a starting position.")
        if (handoff?.resume) {
          await Storyteller.play(false)
          for (let check = 0; ; check++) {
            ensureCurrent()
            const playing = await Storyteller.getIsPlaying()
            ensureCurrent()
            if (playing) break
            if (check === 11)
              throw new Error("The player did not resume playback.")
            await listenerApi.delay(80)
          }
        }
        if (
          !book.position ||
          (format !== "audiobook" && locator !== book.position.locator)
        ) {
          await dispatch(
            localApi.endpoints.updatePosition.initiate(
              {
                bookUuid,
                locator,
                timestamp: book.position?.timestamp ?? Date.now(),
                username: book.readerUsername,
              },
              { track: false },
            ),
          ).unwrap()
          await dispatch(
            localApi.util.getRunningQueryThunk("getBook", { uuid: bookUuid }),
          )
          ensureCurrent()
          const fresh = await dispatch(
            localApi.endpoints.getBook.initiate(
              { uuid: bookUuid },
              { subscribe: false, forceRefetch: true },
            ),
          ).unwrap()
          ensureCurrent()
          if (!fresh || fresh.readerUsername !== book.readerUsername) {
            throw new Error(
              "This book is no longer available for the current reader.",
            )
          }
        }
        ensureCurrent()
        dispatch(
          bookshelfSlice.actions.bookOpenSucceeded({
            attempt,
            tracks,
            trackIndex,
            position,
            readerUsername: book.readerUsername,
          }),
        )
        handoffs.delete(dispatch)
        if (handoff?.resume && ownsAttempt()) {
          // The native play event may have arrived while the open was pending.
          dispatch(bookshelfSlice.actions.isPlayingChanged({ isPlaying: true }))
        }
        rememberOpen(payload, book, locator)
        if (format === "readaloud")
          await removeSupersededDownloads(
            payload,
            dispatch,
            () =>
              ownsAttempt() && getState().bookshelf.bookOpen?.phase === "ready",
          )
      } catch (error) {
        if (loadingAudio && getState().bookshelf.bookOpen?.phase !== "ready") {
          await Storyteller.unload().catch((cleanupError: unknown) =>
            logger.error(describeError(cleanupError)),
          )
        }
        if (error === superseded || !ownsAttempt()) return
        const message = describeError(error)
        logger.error(message)
        // Keep native exception details in diagnostics, not on the retry screen.
        const technical =
          (error instanceof Error && "code" in error) || /[\r\n]/.test(message)
        dispatch(
          bookshelfSlice.actions.bookOpenFailed({
            attempt,
            error: !technical
              ? message
              : loadingAudio
                ? "The audio player couldn’t start. Try opening the book again."
                : "This format couldn’t open. Check the download and try again.",
          }),
        )
      }
    })
  },
})
