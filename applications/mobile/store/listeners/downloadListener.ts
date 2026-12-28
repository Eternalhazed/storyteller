import { type ListenerEffectAPI, isAnyOf } from "@reduxjs/toolkit"
import { Directory, File } from "expo-file-system"
import * as FileSystem from "expo-file-system/legacy"
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake"
import { router } from "expo-router"
import { Alert, AppState } from "react-native"

import { readServerSession } from "@/auth/serverSession"
import {
  getBook,
  getNextQueuedDownload,
  getVisibleBookReader,
} from "@/database/books"
import { db, rawDb } from "@/database/db"
import { describeError } from "@/describeError"
import { logger } from "@/logger"
import {
  type ReadiumManifest,
  Storyteller,
  buildAudiobookManifest,
  extractArchive,
  getPositions,
  openPublication,
} from "@/modules/readium"
import type {
  ReadiumClip,
  ReadiumLocator,
} from "@/modules/readium/src/Readium.types"
import { serverBooksSynced } from "@/store/actions"
import type { AppDispatch, RootState } from "@/store/appState"
import {
  type DownloadFormat,
  createDownloadQueue,
  downloadLifecycle,
} from "@/store/downloadLifecycle"
import { localApi } from "@/store/localApi"
import {
  deleteLocalBookFiles,
  getLocalBookArchiveUrl,
  getLocalBookExtractedUrl,
  getLocalBookFileUrl,
} from "@/store/persistence/files"
import {
  requestReadaloudRepair,
  settleReadaloudRepair,
  startReadaloudRepairWatching,
} from "@/store/readaloudRepair"
import { getDownloadUrl, serverApi } from "@/store/serverApi"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"
import { transferFeedbackSlice } from "@/store/slices/transferFeedbackSlice"
import { type UUID } from "@/uuid"

import {
  createDownloadProgressHandler,
  getDownloadProgress,
} from "./downloadProgress"
import { startAppListening } from "./listenerMiddleware"

const readerChanged = Symbol("reader changed during download")

async function downloadBook(
  bookUuid: UUID,
  format: DownloadFormat,
  listenerApi: ListenerEffectAPI<RootState, AppDispatch>,
) {
  const target = { bookUuid, format }
  const task = downloadLifecycle.begin(target)
  if (!task) return false

  listenerApi.dispatch(
    transferFeedbackSlice.actions.bookDownloadChanged({
      ...target,
      phase: "downloading",
    }),
  )
  let keepAwake = false
  let parsingReadaloud = false
  let cached = false
  let ownsFiles = false
  let reader: string | undefined
  let repairInput:
    | {
        serverUuid: UUID
        fingerprint: string | null
        error?: string
      }
    | undefined
  function updateCachedDownloadState(state: {
    downloadStatus?: "ERROR" | "DOWNLOADED" | "DOWNLOADING" | "QUEUED"
    downloadProgress?: number
  }) {
    listenerApi.dispatch(
      localApi.util.updateQueryData("getBook", { uuid: bookUuid }, (book) => {
        if (!book?.[format]) return
        Object.assign(book[format], state)
      }),
    )
    const index =
      localApi.endpoints.listBooks
        .select()(listenerApi.getState())
        .data?.findIndex((book) => book.uuid === bookUuid) ?? -1
    if (index < 0) return
    listenerApi.dispatch(
      localApi.util.updateQueryData("listBooks", undefined, (books) => {
        const edition = books[index]?.[format]
        if (edition) Object.assign(edition, state)
      }),
    )
  }

  // The runtime task, not a rounded byte percentage, owns the transition to
  // non-cancellable extraction and publication parsing.

  try {
    logger.debug(`Starting download for ${bookUuid} (${format})`)
    const book = await getBook(bookUuid)
    const edition = book?.[format]
    if (
      !book?.serverUuid ||
      !edition ||
      !["DOWNLOADING", "QUEUED", "PAUSED"].includes(edition.downloadStatus) ||
      task.isCancelled()
    )
      return false

    // Read the token and its owner together; a switch between a catalog lookup
    // and a SecureStore read must not start an old reader's download.
    const { server, token } = await readServerSession(book.serverUuid)
    if (server.username !== book.readerUsername || task.isCancelled())
      return false
    reader = book.readerUsername
    if (!token) throw new Error("Sign in again to download this book.")

    await db
      .updateTable(format)
      .set({ downloadStatus: "DOWNLOADING", downloadProgress: 0 })
      .where("bookUuid", "=", bookUuid)
      .execute()
    updateCachedDownloadState({
      downloadStatus: "DOWNLOADING",
      downloadProgress: 0,
    })
    // Recover both partial archives and partial extraction from an interrupted
    // run. This task owns this non-downloaded format until finally settles.
    ownsFiles = true
    await deleteLocalBookFiles(bookUuid, format)
    logger.debug(`Getting local book archive URI for ${bookUuid} (${format})`)
    const localBookArchiveUri = getLocalBookArchiveUrl(book.uuid, format)

    logger.debug(`Creating parent directory for ${localBookArchiveUri}`)
    new File(localBookArchiveUri).parentDirectory.create({
      idempotent: true,
      intermediates: true,
    })

    logger.debug(`Creating download resumable for ${bookUuid} (${format})`)
    let lastProgress = 0
    let savedProgress = 0
    const downloadProgress = createDownloadProgressHandler(
      async (isActive, progressData: FileSystem.DownloadProgressData) => {
        const progress = getDownloadProgress(
          progressData.totalBytesWritten,
          progressData.totalBytesExpectedToWrite,
        )
        if (progress === lastProgress) return
        lastProgress = progress
        logger.debug(`Progress: ${progress}`)
        // Every write reloads the whole library list, which kept the app too
        // busy to scroll. The caches below carry the steps in between.
        if (progress - savedProgress >= 10) {
          savedProgress = progress
          await db.transaction().execute(async (tr) => {
            const { downloadStatus } = await tr
              .selectFrom(format)
              .select(["downloadStatus"])
              .where("bookUuid", "=", bookUuid)
              .executeTakeFirstOrThrow()
            if (!isActive() || downloadStatus === "DOWNLOADED") return

            logger.debug(`Updating download status for ${bookUuid} (${format})`)
            await tr
              .updateTable(format)
              .set({
                downloadStatus: "DOWNLOADING",
                downloadProgress: progress,
              })
              .where("bookUuid", "=", bookUuid)
              .execute()
          })
        }

        if (!isActive()) return

        logger.debug(
          `Updating cached download state for ${bookUuid} (${format})`,
        )
        updateCachedDownloadState({
          downloadStatus: "DOWNLOADING",
          downloadProgress: progress,
        })

        logger.debug(`Downloading...`)

        // TODO: Support pausing
      },
      250,
    )
    const download = FileSystem.createDownloadResumable(
      getDownloadUrl(server.baseUrl, bookUuid, format),
      localBookArchiveUri,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          ...(format === "audiobook" && {
            Accept: "application/audiobook+zip",
          }),
        },
      },
      downloadProgress.update,
    )

    if (task.isCancelled()) return true

    let result
    try {
      logger.debug(`Activating keep awake for ${bookUuid} (${format})`)
      await activateKeepAwakeAsync(`download.${bookUuid}.${format}`)
      keepAwake = true
      if (task.isCancelled()) return true
      task.setCancelTransfer(() => download.cancelAsync())
      logger.debug(`Starting download for ${bookUuid} (${format})`)
      result = await download.downloadAsync()
    } finally {
      downloadProgress.cancel()
    }

    if (task.isCancelled()) return true
    if ((await getVisibleBookReader(bookUuid)) !== reader) throw readerChanged
    if (!result) throw new Error("Download stopped before completion")
    if (result.status !== 200) {
      throw new Error(`Download failed (HTTP ${result.status})`)
    }
    if (!task.prepare()) return true
    listenerApi.dispatch(
      transferFeedbackSlice.actions.bookDownloadChanged({
        ...target,
        phase: "preparing",
      }),
    )
    if (format === "readaloud") {
      parsingReadaloud = true
      repairInput = {
        serverUuid: book.serverUuid,
        fingerprint:
          Object.entries(result.headers).find(
            ([name]) => name.toLowerCase() === "x-readaloud-fingerprint",
          )?.[1] ?? null,
      }
    }

    logger.debug(`Download complete for ${bookUuid} (${format})`)
    logger.debug(`Extracting archive for ${bookUuid} (${format})`)

    const localExtractedUri = getLocalBookExtractedUrl(bookUuid, format)
    logger.debug(`Getting extracted directory for ${localExtractedUri}`)
    const extractedDirectory = new Directory(localExtractedUri)
    logger.debug(`Creating extracted directory for ${localExtractedUri}`)
    extractedDirectory.create({
      idempotent: true,
      intermediates: true,
    })

    logger.debug(
      `Extracting archive for ${localBookArchiveUri} to ${extractedDirectory.uri}`,
    )
    await extractArchive(localBookArchiveUri, extractedDirectory.uri)

    new File(localBookArchiveUri).delete()

    if (format === "audiobook") {
      logger.debug(`Reading audiobook manifest for ${bookUuid} (${format})`)
      const manifestFile = new File(
        extractedDirectory,
        "manifest.audiobook-manifest",
      )
      const manifestText = await manifestFile.text()
      const manifest = JSON.parse(manifestText) as ReadiumManifest
      if (
        !manifest.readingOrder?.length ||
        manifest.readingOrder.some(
          (link) =>
            !new File(getLocalBookFileUrl(bookUuid, format, link.href)).exists,
        )
      ) {
        throw new Error("The audiobook download is missing its audio tracks.")
      }

      logger.debug(`Updating audiobook manifest for ${bookUuid} (${format})`)
      await db
        .updateTable("audiobook")
        .set({
          manifest: JSON.stringify(manifest) as unknown as ReadiumManifest,
        })
        .where("bookUuid", "=", bookUuid)
        .execute()
    } else {
      logger.debug(`Reading EPUB manifest`)
      // Preparation must not replace the native publication of a same-title
      // ebook/read-along that is still open in the reader.
      const epubManifest = await openPublication(
        edition.uuid,
        extractedDirectory.uri,
      )
      let narration: {
        audioManifest: ReadiumManifest
        clips: ReadiumClip[]
      } | null = null
      if (format === "readaloud") {
        const audioManifest = await buildAudiobookManifest(edition.uuid)
        const clips = await Storyteller.getOverlayClips(edition.uuid)
        if (!audioManifest.readingOrder.length || !clips.length) {
          const overlays =
            epubManifest.resources?.filter(
              (resource) => resource.type === "application/smil+xml",
            ).length ?? 0
          throw new Error(
            `Read-along has no audio tracks (${overlays} overlay files found, ${clips.length} clips parsed, 0 audio resources matched).`,
          )
        }
        if (
          audioManifest.readingOrder.some(
            (link) =>
              !new File(getLocalBookFileUrl(bookUuid, format, link.href))
                .exists,
          )
        ) {
          throw new Error(
            "The read-along download is missing its audio tracks.",
          )
        }
        const audioHrefs = new Set(
          audioManifest.readingOrder.map((link) => link.href),
        )
        if (clips.some((clip) => !audioHrefs.has(clip.relativeUrl))) {
          throw new Error(
            "The read-along download has narration clips without matching audio tracks.",
          )
        }
        narration = { audioManifest, clips }
      }
      const positions = await getPositions(edition.uuid)
      if (!positions.length) {
        throw new Error("The download has no readable text positions.")
      }
      parsingReadaloud = false

      await db
        .updateTable(format)
        .set({
          ...(narration
            ? {
                epubManifest: JSON.stringify(
                  epubManifest,
                ) as unknown as ReadiumManifest,
                audioManifest: JSON.stringify(
                  narration.audioManifest,
                ) as unknown as ReadiumManifest,
                clips: JSON.stringify(
                  narration.clips,
                ) as unknown as ReadiumClip[],
              }
            : {
                manifest: JSON.stringify(
                  epubManifest,
                ) as unknown as ReadiumManifest,
              }),
          positions: JSON.stringify(positions) as unknown as ReadiumLocator[],
        })
        .where("bookUuid", "=", bookUuid)
        .execute()

      logger.debug("Cached publication metadata in local db")
    }

    const published = await db
      .updateTable(format)
      .set({
        downloadProgress: 100,
        downloadStatus: "DOWNLOADED",
      })
      .where("bookUuid", "=", bookUuid)
      .where(
        "bookUuid",
        "in",
        db
          .selectFrom("visibleBook")
          .select("uuid")
          .where("username", "=", reader),
      )
      .executeTakeFirst()
    if (!published.numUpdatedRows) throw readerChanged
    cached = true

    await rawDb.flushPendingReactiveQueries()

    updateCachedDownloadState({
      downloadStatus: "DOWNLOADED",
      downloadProgress: 100,
    })
    logger.debug(`Download complete`)

    listenerApi.dispatch(
      localApi.util.invalidateTags([{ type: "Books", id: bookUuid }]),
    )
    listenerApi.dispatch(
      localApi.endpoints.refreshBookXray.initiate(
        { bookUuid },
        { track: false },
      ),
    )
    listenerApi.dispatch(
      localApi.endpoints.refreshBookMaps.initiate(
        { bookUuid },
        { track: false },
      ),
    )
    if (format === "readaloud") {
      const { dispatch, getState } = listenerApi
      const open = getState().bookshelf.bookOpen
      if (
        open?.phase === "ready" &&
        open.bookUuid === bookUuid &&
        open.format === "audiobook"
      ) {
        const title = book.title
        const canSwitchEdition = async () => {
          return (
            getState().bookshelf.bookOpen === open &&
            (await getVisibleBookReader(bookUuid)) === reader &&
            getState().bookshelf.bookOpen === open
          )
        }
        const offerSwitch = async () => {
          if (!(await canSwitchEdition())) return
          Alert.alert(
            "Read-along ready",
            `The read-along for ${title} is downloaded. Switch at your current position or keep listening to the audiobook.`,
            [
              { text: "Keep listening", style: "cancel" },
              {
                text: "Switch to read-along",
                onPress() {
                  void canSwitchEdition()
                    .then((canSwitch) => {
                      if (!canSwitch) return
                      dispatch(
                        bookshelfSlice.actions.bookOpened({
                          bookUuid,
                          format: "readaloud",
                          resumePlayback: true,
                        }),
                      )
                      router.navigate({
                        pathname: "/listen/[uuid]",
                        params: { uuid: bookUuid, format: "readaloud" },
                      })
                    })
                    .catch((error: unknown) =>
                      logger.error(describeError(error)),
                    )
                },
              },
            ],
          )
        }
        if (AppState.currentState === "active") {
          await offerSwitch()
        } else {
          const subscription = AppState.addEventListener("change", (state) => {
            if (state !== "active") return
            subscription.remove()
            void offerSwitch().catch((error: unknown) =>
              logger.error(describeError(error)),
            )
          })
        }
      }
    }
  } catch (e) {
    if (task.isCancelled() || cached) return true
    const accountChanged =
      e === readerChanged ||
      (reader !== undefined &&
        (await getVisibleBookReader(bookUuid)) !== reader)
    if (!accountChanged) logger.error(describeError(e))

    if (ownsFiles) {
      try {
        await deleteLocalBookFiles(bookUuid, format)
      } catch (error) {
        logger.error(describeError(error))
      }
    }

    const downloadStatus = accountChanged ? "QUEUED" : "ERROR"
    await db
      .updateTable(format)
      .set({ downloadStatus, downloadProgress: 0 })
      .where("bookUuid", "=", bookUuid)
      .execute()

    await rawDb.flushPendingReactiveQueries()

    updateCachedDownloadState({ downloadStatus, downloadProgress: 0 })
    if (accountChanged) return false

    const error = describeError(e)
    if (parsingReadaloud && repairInput) {
      repairInput.error = error
    } else {
      listenerApi.dispatch(
        transferFeedbackSlice.actions.bookTransferFailed(
          `Failed to download ${format}: ${error}`,
        ),
      )
    }
  } finally {
    if (keepAwake) {
      try {
        await deactivateKeepAwake(`download.${bookUuid}.${format}`)
      } catch (error) {
        logger.error(describeError(error))
      }
    }
    task.finish()
    listenerApi.dispatch(
      transferFeedbackSlice.actions.bookDownloadSettled(target),
    )
  }
  if (repairInput?.error && (await getVisibleBookReader(bookUuid)) === reader) {
    void requestReadaloudRepair(listenerApi.dispatch, {
      ...repairInput,
      bookUuid,
      reason: "device-error",
      downloadAfterRepair: true,
    })
  }
  return true
}

const processDownloadQueue = createDownloadQueue<
  ListenerEffectAPI<RootState, AppDispatch>
>(async (listenerApi, skipped) => {
  const target = await getNextQueuedDownload(skipped)
  if (!target) return "empty"
  if (downloadLifecycle.isReserved(target)) return { skip: target }
  const processed = await downloadBook(
    target.bookUuid,
    target.format,
    listenerApi,
  )
  return processed ? "processed" : { skip: target }
})

startAppListening({
  matcher: isAnyOf(
    localApi.endpoints.downloadBook.matchFulfilled,
    localApi.endpoints.cancelDownload.matchFulfilled,
    localApi.endpoints.cancelDownload.matchRejected,
    localApi.endpoints.deleteBook.matchFulfilled,
    localApi.endpoints.deleteBook.matchRejected,
    serverBooksSynced,
  ),
  effect: async (action, listenerApi) => {
    await processDownloadQueue(
      listenerApi,
      localApi.endpoints.downloadBook.matchFulfilled(action) ||
        serverBooksSynced.match(action),
    )
  },
})

startAppListening({
  matcher: localApi.endpoints.getGlobalPreferences.matchFulfilled,
  effect: async (_, listenerApi) => {
    listenerApi.unsubscribe()
    await Promise.all([
      startReadaloudRepairWatching(listenerApi.dispatch),
      processDownloadQueue(listenerApi, true),
    ])
  },
})

startAppListening({
  matcher: serverApi.endpoints.getBook.matchFulfilled,
  effect: async (action, listenerApi) => {
    const args = action.meta.arg.originalArgs
    const { startedTimeStamp } = serverApi.endpoints.getBook.select(args)(
      listenerApi.getState(),
    )
    await settleReadaloudRepair(
      listenerApi.dispatch,
      args,
      action.payload,
      startedTimeStamp,
    )
  },
})
