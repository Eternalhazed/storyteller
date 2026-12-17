import { isAnyOf } from "@reduxjs/toolkit"
import { Platform } from "react-native"

import { logger } from "@/logger"
import { Storyteller, getClip } from "@/modules/readium"
import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"
import {
  bookDoubleTapped,
  passageSurfaceEntered,
  readerArrivalReported,
} from "@/store/actions"
import { runBookOperation } from "@/store/bookOperations"
import { seekAndConfirm } from "@/store/confirmedSeek"
import { localApi } from "@/store/localApi"
import { recordRecentPosition } from "@/store/recentPositions"
import {
  getCurrentlyPlayingBookUuid,
  getCurrentlyPlayingFormat,
  getIsPlaying,
  getPlaybackRate,
} from "@/store/selectors/bookshelfSelectors"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"
import {
  type Passage,
  type PassageContext,
  isMoving,
  passageSlice,
  samePassageContext,
} from "@/store/slices/passageSlice"

import { startAppListening } from "./listenerMiddleware"
import { getLocatorFromTrackPosition } from "./syncListeners"

const { actions: passage } = passageSlice

startAppListening({
  actionCreator: bookDoubleTapped,
  effect: ({ payload: { bookUuid, locator, origin } }, api) => {
    const state = api.getState()
    const context: PassageContext = {
      bookUuid,
      format: "readaloud",
      surface: "text",
    }
    const { navigation, narrationHold } = state.passage
    if (
      getCurrentlyPlayingBookUuid(state) !== bookUuid ||
      getCurrentlyPlayingFormat(state) !== context.format ||
      !locator.locations?.fragments?.[0] ||
      isMoving(navigation?.move) ||
      (narrationHold && samePassageContext(narrationHold, context))
    )
      return
    const viewport =
      navigation &&
      samePassageContext(navigation.context, context) &&
      (navigation.detached || navigation.preview)
        ? navigation.viewport.locator
        : origin
    if (locator.href.split("#", 1)[0] !== viewport.href.split("#", 1)[0]) return
    api.dispatch(
      passage.jump({
        ...context,
        purpose: "play-here",
        target: { locator },
        origin: viewport,
      }),
    )
  },
})

startAppListening({
  predicate: (_, state, previous) => {
    const move = state.passage.navigation?.move
    return (
      move?.state === "requested" &&
      move.id !== previous.passage.navigation?.move?.id
    )
  },
  effect: async (_, api) => {
    const nav = api.getState().passage.navigation
    const move = nav?.move
    if (!nav || !move) return
    const { id, purpose, target } = move
    const { bookUuid, format, surface } = nav.context
    const isCurrent = () => api.getState().passage.navigation?.move?.id === id
    const session = api.getState().bookshelf.bookOpen
    const ownsPlayer = () =>
      api.getState().bookshelf.bookOpen === session &&
      getCurrentlyPlayingBookUuid(api.getState()) === bookUuid &&
      getCurrentlyPlayingFormat(api.getState()) === format
    const writePosition = (
      locator: ReadiumLocator,
      timestamp = Date.now(),
      username?: string,
    ) =>
      api
        .dispatch(
          localApi.endpoints.updatePosition.initiate(
            {
              bookUuid,
              locator,
              timestamp,
              ...(username !== undefined && { username }),
            },
            { track: false },
          ),
        )
        .unwrap()

    async function captureAudio() {
      const track = await Storyteller.getCurrentTrack()
      const seconds = await Storyteller.getPosition()
      if (
        !isCurrent() ||
        !ownsPlayer() ||
        !track ||
        track.bookUuid !== bookUuid ||
        !Number.isFinite(seconds)
      )
        return null
      return { track, point: { relativeUri: track.relativeUri, seconds } }
    }

    function seekAudio(point: NonNullable<Passage["audio"]>) {
      return seekAndConfirm({
        bookUuid,
        ...point,
        current: () => isCurrent() && ownsPlayer(),
        delay: api.delay,
        skipEmit: true,
      })
    }

    async function requireNarrationQueue(relativeUri: string) {
      const { tracks } = api.getState().bookshelf
      let track = await Storyteller.getCurrentTrack()
      if (!isCurrent() || !ownsPlayer()) return
      if (!track && Platform.OS === "android" && session?.phase === "ready") {
        // Continue can reuse a ready book after Android dropped its media service.
        // Rebuild only the lost queue, not the book or its saved position.
        if (
          !tracks.some(
            (item) =>
              item.bookUuid === bookUuid && item.relativeUri === relativeUri,
          )
        )
          throw new Error("Missing narration track")
        await runBookOperation(async () => {
          if (!isCurrent() || !ownsPlayer()) return
          const { currentTrackIndex, position } = api.getState().bookshelf
          await Storyteller.recoverNarrationQueue(
            tracks,
            session.attempt,
            currentTrackIndex,
            position,
          )
          if (!isCurrent() || !ownsPlayer()) return
          await Storyteller.setRate(getPlaybackRate(api.getState()))
          track = await Storyteller.getCurrentTrack()
        })
      }
      if (track?.bookUuid !== bookUuid)
        throw new Error("Book narration unavailable")
    }

    async function playHere(point: NonNullable<Passage["audio"]>) {
      await seekAudio(point)
      if (!isCurrent() || !ownsPlayer()) return
      await Storyteller.play(false)
      // MediaController can acknowledge play without starting playback.
      for (let check = 0; isCurrent() && ownsPlayer(); check++) {
        if (await Storyteller.getIsPlaying()) return
        if (check === 11) {
          if (isCurrent() && ownsPlayer()) await Storyteller.pause()
          throw new Error("Narration did not start")
        }
        await api.delay(80)
      }
    }

    async function confirmReaderArrival(locator: ReadiumLocator) {
      let reached = false
      const arrival = api.condition((action) => {
        if (!isCurrent()) return true
        if (!readerArrivalReported.match(action) || action.payload.id !== id)
          return false
        reached = action.payload.arrived
        return true
      }, 12_000)
      api.dispatch(passage.displayRequested({ id, locator }))
      if (!(await arrival) || !reached)
        throw new Error("Reader did not reach the selected passage")
    }

    try {
      if (!ownsPlayer()) throw new Error("Book changed")
      const returnToNarration =
        purpose === "reveal-narration" || purpose === "resume-narration"
      let anchor = nav.anchor
      const book = returnToNarration
        ? null
        : await api
            .dispatch(
              localApi.endpoints.getBook.initiate(
                { uuid: bookUuid },
                { subscribe: false },
              ),
            )
            .unwrap()
      if (!isCurrent() || !ownsPlayer()) return
      if (
        !returnToNarration &&
        (!book?.position || book[format]?.downloadStatus !== "DOWNLOADED")
      ) {
        throw new Error("Edition unavailable")
      }
      if (
        purpose === "play-here" &&
        (session?.phase !== "ready" ||
          session.readerUsername !== book?.readerUsername)
      )
        throw new Error("Narration session changed")
      if (
        move.openedPreview &&
        format === "readaloud" &&
        surface === "text" &&
        getIsPlaying(api.getState())
      )
        api.dispatch(passage.livePreviewStarted({ id }))
      if (
        format !== "ebook" &&
        surface === "audio" &&
        !returnToNarration &&
        ((nav.preview && purpose !== "play-here") ||
          purpose === "return" ||
          purpose === "leave")
      ) {
        await Storyteller.pause()
        if (!isCurrent() || !ownsPlayer()) return
      }
      if (
        format !== "ebook" &&
        surface === "audio" &&
        !anchor.audio &&
        (move.openedPreview || purpose === "chapter")
      ) {
        const sample = await captureAudio()
        if (!sample) throw new Error("Player position unavailable")
        const locator = await getLocatorFromTrackPosition(
          bookUuid,
          format,
          sample.track,
          sample.point.seconds,
        )
        if (!isCurrent() || !ownsPlayer()) return
        anchor = { locator: locator ?? anchor.locator, audio: sample.point }
        // The pause event cannot save while we hold the checkpoint.
        if (move.openedPreview && locator)
          await writePosition(locator, undefined, book?.readerUsername)
        if (!isCurrent() || !ownsPlayer()) return
        api.dispatch(passage.originCaptured({ id, origin: anchor }))
      }
      if (purpose === "leave") {
        if (anchor.audio) await seekAudio(anchor.audio)
        if (isCurrent())
          api.dispatch(passage.moveCompleted({ id, viewport: anchor }))
        return
      }

      let locator =
        purpose === "keep"
          ? (book?.position?.locator ?? null)
          : purpose === "return"
            ? anchor.locator
            : "locator" in target
              ? target.locator
              : null
      let audio =
        purpose === "return"
          ? anchor.audio
          : "audio" in target
            ? target.audio
            : undefined
      if (purpose === "continue" && surface === "audio") {
        const sample = await captureAudio()
        if (!sample) throw new Error("Player position unavailable")
        locator =
          (await getLocatorFromTrackPosition(
            bookUuid,
            format,
            sample.track,
            sample.point.seconds,
          )) ?? null
      }

      if (
        surface === "text" &&
        locator &&
        purpose !== "continue" &&
        purpose !== "keep" &&
        purpose !== "play-here"
      ) {
        await confirmReaderArrival(locator)
      }
      if (!isCurrent() || !ownsPlayer()) return
      if (returnToNarration) {
        api.dispatch(
          passage.moveCompleted({
            id,
            viewport: { locator: locator ?? anchor.locator },
          }),
        )
        if (purpose === "resume-narration") await Storyteller.play(false)
        return
      }
      locator =
        api.getState().passage.navigation?.move?.resolvedLocator ?? locator

      if (
        format !== "ebook" &&
        purpose !== "keep" &&
        !(purpose === "continue" && surface === "audio") &&
        !(
          surface === "text" &&
          (purpose === "reference" || (purpose === "return" && nav.preview))
        )
      ) {
        if (!audio && locator && book) {
          const positions =
            format === "readaloud" &&
            purpose !== "play-here" &&
            !locator.locations?.fragments?.length
              ? await api
                  .dispatch(
                    localApi.endpoints.getBookPositions.initiate(
                      { bookUuid, format },
                      { subscribe: false },
                    ),
                  )
                  .unwrap()
              : null
          const clip = await getClip(book, format, locator, positions)
          if (clip)
            audio = { relativeUri: clip.relativeUrl, seconds: clip.start }
        }
        if (
          !audio &&
          (surface === "audio" ||
            purpose === "play-here" ||
            (purpose === "chapter" && getIsPlaying(api.getState())))
        )
          throw new Error("Passage has no audio position")
        if (audio && purpose === "play-here") {
          if (!isCurrent() || !ownsPlayer()) return
          const point = audio
          await requireNarrationQueue(point.relativeUri)
          if (!isCurrent() || !ownsPlayer()) return
          // The page may have changed while the clip or queue was being resolved.
          if (surface === "text" && locator) await confirmReaderArrival(locator)
          await runBookOperation(() => playHere(point))
        } else if (audio) await seekAudio(audio)
      }
      if (!locator && audio) {
        const { relativeUri, seconds } = audio
        const tracks = await Storyteller.getTracks()
        const track = tracks.find(
          (candidate) =>
            candidate.relativeUri === relativeUri &&
            candidate.bookUuid === bookUuid,
        )
        if (track)
          locator =
            (await getLocatorFromTrackPosition(
              bookUuid,
              format,
              track,
              seconds,
            )) ?? null
      }
      if (!isCurrent() || !ownsPlayer()) return
      if (!locator) throw new Error("Passage has no saved position")
      const latestRemote = api.getState().passage.navigation?.remote
      if (purpose !== "reference" && !(purpose === "return" && nav.preview)) {
        if (locator.locations?.searchMatchLength && locator.text) {
          const { text: _, ...coordinate } = locator
          locator = coordinate
        }
        const timestamp =
          purpose === "remote"
            ? nav.remote?.timestamp
            : latestRemote
              ? Math.max(Date.now(), latestRemote.timestamp + 1)
              : undefined
        await writePosition(locator, timestamp, book?.readerUsername)
        if (!isCurrent() || !ownsPlayer()) return
        if (
          book &&
          (purpose === "remote" ||
            purpose === "chapter" ||
            purpose === "continue" ||
            purpose === "play-here")
        ) {
          void recordRecentPosition(
            nav.context,
            locator,
            purpose === "remote" ? "remote" : "jump",
            undefined,
            book,
          ).catch((error) =>
            logger.warn("Could not save recent reading position", error),
          )
        }
      }
      if (!isCurrent() || !ownsPlayer()) return
      api.dispatch(passage.moveCompleted({ id, viewport: { locator } }))
    } catch (error) {
      if (!isCurrent()) return
      logger.warn("Could not complete passage navigation", error)
      if (purpose === "leave") {
        // Reload the saved origin on next open rather than keep preview audio queued.
        if (ownsPlayer())
          api.dispatch(bookshelfSlice.actions.miniPlayerWidgetSwiped())
        api.dispatch(passage.reset())
      } else {
        api.dispatch(passage.moveFailed({ id }))
      }
    }
  },
})

startAppListening({
  actionCreator: passageSurfaceEntered,
  effect: (action, api) => {
    const { narrationHold, navigation } = api.getState().passage
    const context = navigation?.context ?? narrationHold
    const { bookUuid, format, surface } = action.payload
    if (
      context?.bookUuid === bookUuid &&
      context.format === format &&
      context.surface !== surface &&
      navigation?.move?.purpose !== "leave"
    ) {
      api.dispatch(passage.command(context, "leave"))
    }
  },
})

startAppListening({
  matcher: isAnyOf(
    bookshelfSlice.actions.bookOpened,
    bookshelfSlice.actions.playerAttached,
    bookshelfSlice.actions.miniPlayerWidgetSwiped,
    bookshelfSlice.actions.bookDeleted,
  ),
  effect: (action, api) => {
    const { navigation, narrationHold } = api.getState().passage
    const context = navigation?.context ?? narrationHold
    if (!context) return
    if (bookshelfSlice.actions.bookDeleted.match(action)) {
      if (context.bookUuid === action.payload.bookUuid)
        api.dispatch(passage.reset())
    } else if (
      api.getState().bookshelf.bookOpen !==
      api.getOriginalState().bookshelf.bookOpen
    ) {
      api.dispatch(passage.reset())
    }
  },
})
