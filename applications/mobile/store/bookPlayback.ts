import { getBook } from "@/database/books"
import { describeError } from "@/describeError"
import { logger } from "@/logger"
import {
  Storyteller,
  buildAudiobookLocator,
  getFragment,
} from "@/modules/readium"
import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"
import { type AppDispatch } from "@/store/appState"
import { type BookFormat } from "@/store/bookOperations"
import type { localApi } from "@/store/localApi"
import { getLocalBookFileUrl } from "@/store/persistence/files"

// Call while holding the book operation lock and before handing the native
// player to another format. The Redux selection may already point elsewhere.
export async function stopBookPlayback(
  dispatch: AppDispatch,
  updatePosition: typeof localApi.endpoints.updatePosition,
  previous?: BookFormat,
  strict = false,
): Promise<void> {
  await Storyteller.pause()
  if (previous && previous.format !== "ebook") {
    try {
      const { bookUuid, format } = previous
      const track = await Storyteller.getCurrentTrack()
      if (
        track?.bookUuid !== bookUuid ||
        track.uri !== getLocalBookFileUrl(bookUuid, format, track.relativeUri)
      ) {
        throw new Error("Could not identify the current playback track.")
      }
      const book = await getBook(bookUuid)
      if (!book) {
        throw new Error("This book is not available for the current reader.")
      }
      const position = await Storyteller.getPosition()
      if (!Number.isFinite(position) || position < 0) {
        throw new Error("Could not save the current playback position.")
      }
      let locator: ReadiumLocator | undefined
      if (format === "audiobook") {
        const tracks = await Storyteller.getTracks()
        if (strict) {
          const readingOrder = book.audiobook?.manifest?.readingOrder
          if (
            !readingOrder ||
            tracks.length !== readingOrder.length ||
            tracks.some(
              (item, index) => item.relativeUri !== readingOrder[index]?.href,
            )
          ) {
            throw new Error(
              "The playback queue does not match the downloaded audiobook.",
            )
          }
        }
        locator = buildAudiobookLocator(tracks, track, position)
      } else {
        locator = (await getFragment(bookUuid, track.relativeUri, position))
          ?.locator
      }
      if (!locator) {
        throw new Error("Could not save the current playback position.")
      }
      const timestamp = Date.now()
      await dispatch(
        updatePosition.initiate(
          { bookUuid, locator, timestamp, username: book.readerUsername },
          { track: false },
        ),
      ).unwrap()
      if (strict) {
        const saved = await getBook(bookUuid)
        if (
          saved?.readerUsername !== book.readerUsername ||
          saved.position?.timestamp !== timestamp
        ) {
          throw new Error("Could not save the current playback position.")
        }
      }
    } catch (error) {
      if (strict) throw error
      logger.error(describeError(error))
    }
  }
  await Storyteller.unload()
}
