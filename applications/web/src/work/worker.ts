import { randomUUID } from "node:crypto"
import { mkdir, readFile, readdir, rm } from "node:fs/promises"
import { basename, dirname, extname, join } from "node:path"
import type { MessagePort } from "node:worker_threads"

import {
  align,
  ctcAlign,
  emit,
  markup,
  processAudiobook,
  transcribe,
} from "@storyteller/align"
import { Epub, MemoryAdapter } from "@storyteller/epub"
import { scratchPath } from "@storyteller/fs"
import {
  createTiming,
  formatSingleReport,
  resolveCtcDevice,
} from "@storyteller/ghost-story"
import { isCtcModelVariant } from "@storyteller/ghost-story/constants"
import { readBookSource } from "@storyteller/xray/epub"

import { getExtractedCover } from "@/assets/covers"
import {
  deleteProcessed,
  deleteProcessedAudio,
  deleteTranscriptions,
  getProcessedAudioFiles,
} from "@/assets/fs"
import { writeMetadataToEpub } from "@/assets/metadata"
import {
  getAlignmentReportFilepath,
  getEmissionsFilepath,
  getInternalReadaloudFilepath,
  getProcessedAudioFilepath,
  getReadaloudFilepath,
  getTranscriptionsFilepath,
} from "@/assets/paths"
import {
  ReadaloudInspectionError,
  isInternalReadaloudPath,
  publishValidatedReadaloud,
} from "@/assets/readaloud"
import { getAlignmentDecisions } from "@/database/alignmentDecisions"
import {
  type AnyReport,
  createAlignmentReport,
} from "@/database/alignmentReports"
import {
  type BookRelationsUpdate,
  type BookUpdate,
  type BookWithRelations,
  getBookOrThrow,
} from "@/database/books"
import {
  formatTranscriptionEngineDetails,
  getSetting,
  getSettings,
} from "@/database/settings"
import { env } from "@/env"
import { logger } from "@/logging"
import type { UUID } from "@/uuid"
import { getCurrentVersion } from "@/versions"
import { rangeBehaviourSettings } from "@/work/rangeBehaviour"

import type { ControlMessage, RestartMode } from "./distributor"
import {
  type AlignmentJobSummary,
  type JobStats,
  buildJobStats,
} from "./jobStats"
import type { RunConfig } from "./runConfig"

const STAGES = ["SPLIT_TRACKS", "TRANSCRIBE_CHAPTERS", "SYNC_CHAPTERS"] as const

if (process.env["DEBUG_WORKER"] === "true") {
  void import("node:inspector").then(({ default: inspector }) =>
    inspector.open(9231, "0.0.0.0", true),
  )
}

export async function readXraySource({ epubPath }: { epubPath: string }) {
  return await readBookSource(epubPath)
}

export { generateBookMaps, upgradeBookMaps } from "./bookMaps/generate"

export default async function processBook({
  jobUuid,
  bookUuid,
  restart,
  config,
  port,
}: {
  jobUuid: UUID
  bookUuid: UUID
  restart: RestartMode
  config: RunConfig | null
  port: MessagePort
}): Promise<JobStats | undefined> {
  const abort = new AbortController()
  const { signal } = abort
  port.on("message", (message: Partial<ControlMessage> | null) => {
    if (message?.type === "abort") {
      abort.abort(new DOMException("Processing stopped by user", "AbortError"))
    }
  })

  const processTiming = createTiming()
  processTiming.setMetadata("bookUuid", bookUuid)
  processTiming.setMetadata("restartMode", restart || "continue")

  async function updateBook(
    update: BookUpdate | null,
    relations: BookRelationsUpdate = {},
    runStart = false,
  ) {
    const requestId = randomUUID()
    const promise = new Promise<BookWithRelations>((resolve) => {
      function listener(message: { requestId: UUID; book: BookWithRelations }) {
        if (message.requestId === requestId) {
          port.off("message", listener)
          resolve(message.book)
        }
      }
      port.on("message", listener)
    })

    port.postMessage({ requestId, update, relations, runStart })

    return await promise
  }

  async function getEffectiveSettings() {
    const settings = await getSettings()
    return config ? { ...settings, ...config } : settings
  }

  let book = await getBookOrThrow(bookUuid)
  let alignmentSummary: AlignmentJobSummary | null = null

  let requestedStage = book.readaloud?.currentStage ?? "SPLIT_TRACKS"
  if (restart === "full") {
    await processTiming.timeAsync("delete_all_cache", () =>
      deleteProcessed(book),
    )
    requestedStage = "SPLIT_TRACKS"
  } else if (restart === "transcode") {
    await processTiming.timeAsync("delete_transcoded_audio", () =>
      deleteProcessedAudio(book),
    )
    requestedStage = "SPLIT_TRACKS"
  } else if (restart === "transcription") {
    await processTiming.timeAsync("delete_transcriptions", () =>
      deleteTranscriptions(book),
    )
    requestedStage = "TRANSCRIBE_CHAPTERS"
  } else if (restart === "sync") {
    requestedStage = "SYNC_CHAPTERS"
  }

  const bookRefForLog = `"${book.title}" (uuid: ${bookUuid})`

  const runLanguage = config?.language ?? book.language
  let locale: Intl.Locale
  if (runLanguage) {
    locale = new Intl.Locale(runLanguage)
  } else {
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    using epub = await Epub.from(book.ebook!.filepath)
    locale = (await epub.getLanguage()) ?? new Intl.Locale("en-US")
  }

  const stageIndex = STAGES.indexOf(requestedStage)

  const alignerSettings = await getEffectiveSettings()
  const alignerInputDir =
    alignerSettings.aligner === "ctc"
      ? getEmissionsFilepath(book)
      : getTranscriptionsFilepath(book)
  const [alignerInputs, processedAudio] = await Promise.all([
    readdir(alignerInputDir).catch(() => []),
    getProcessedAudioFiles(book).catch(() => []),
  ])
  const alignerInputNames = config?.repairReadaloud
    ? new Set(alignerInputs)
    : null
  const haveAlignerInputs = alignerInputNames
    ? processedAudio.every((filename) => {
        const track = basename(filename, extname(filename))
        return (
          alignerInputNames.has(`${track}.json`) ||
          (alignerSettings.aligner === "ctc" &&
            alignerInputNames.has(`${track}.emissions`))
        )
      })
    : alignerInputs.some(
        (name) => name.endsWith(".json") || name.endsWith(".emissions"),
      )

  const transcribeIndex = STAGES.indexOf("TRANSCRIBE_CHAPTERS")
  const startIndex =
    stageIndex > 0 && processedAudio.length === 0
      ? 0
      : stageIndex > transcribeIndex && !haveAlignerInputs
        ? transcribeIndex
        : stageIndex

  if (startIndex === 0 && stageIndex > 0) {
    logger.info(
      `No transcoded audio on disk for ${bookRefForLog}, restarting from the split step`,
    )
  } else if (startIndex < stageIndex) {
    logger.info(
      `No ${alignerSettings.aligner === "ctc" ? "emissions" : "transcriptions"} on disk for ${bookRefForLog}, restarting from the transcription step`,
    )
  }

  const remainingStages = STAGES.slice(startIndex)

  for (const stage of remainingStages) {
    const PROGRESS_WRITE_STEPS = 100
    let lastWrittenProgress = 0
    let pendingProgress = Promise.resolve()

    const onProgress = (progress: number) => {
      const reachedNewStep =
        Math.floor(progress * PROGRESS_WRITE_STEPS) >
        Math.floor(lastWrittenProgress * PROGRESS_WRITE_STEPS)

      if (!reachedNewStep) return

      lastWrittenProgress = progress

      pendingProgress = pendingProgress.then(async () => {
        await updateBook(null, {
          readaloud: {
            status: "PROCESSING",
            currentStage: stage,
            stageProgress: progress,
          },
        })
      })
    }

    try {
      signal.throwIfAborted()
      book = await updateBook(
        null,
        {
          readaloud: {
            status: "PROCESSING",
            currentStage: stage,
            stageProgress: 0,
          },
        },
        stage === remainingStages[0],
      )

      if (stage === "SPLIT_TRACKS") {
        await deleteProcessedAudio(book)

        const settings = await getEffectiveSettings()
        logger.info("Pre-processing...")
        await processTiming.timeAsync("split_tracks", () =>
          processAudiobook(
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
            book.audiobook!.filepath,
            getProcessedAudioFilepath(book),
            {
              maxLength: settings.maxTrackLength,
              parallelism: settings.parallelTranscodes,
              encoding: {
                codec: settings.codec,
                bitrate: settings.bitrate,
              },
              logger,
              onProgress,
              signal,
            },
          ),
        )
      }

      if (stage === "TRANSCRIBE_CHAPTERS") {
        const settings = await getEffectiveSettings()

        if (settings.aligner === "ctc") {
          logger.info("Generating emissions...")
          const engine = settings.ctcEngine ?? "ctc-local"
          const device =
            engine === "ctc-local"
              ? resolveCtcDevice(
                  settings.ctcDevice,
                  env.STORYTELLER_WHISPER_VARIANT,
                )
              : null
          const family = settings.ctcModel ?? "quartznet15x5"
          const model =
            family === "mms" ||
            isCtcModelVariant(`${family}_${locale.language}`)
              ? family
              : "mms"
          if (model !== family) {
            logger.warn(
              `${family} has no ${locale.language} model, using mms for ${bookRefForLog}`,
            )
          }
          await processTiming.timeAsync("transcribe_chapters", () =>
            emit(getProcessedAudioFilepath(book), getEmissionsFilepath(book), {
              engine,
              device,
              model,
              dtype: settings.ctcDtype,
              batchSize: settings.ctcBatchSize,
              language: locale,
              serverUrl: settings.ctcServerUrl,
              serverApiKey: settings.ctcServerApiKey,
              onProgress,
              logger,
              signal,
            }),
          )
        } else {
          logger.info("Transcribing...")
          await processTiming.timeAsync("transcribe_chapters", () =>
            transcribe(
              getProcessedAudioFilepath(book),
              getTranscriptionsFilepath(book),
              locale,
              {
                onProgress,
                engine: settings.transcriptionEngine,
                parallelism: settings.parallelTranscribes,
                model: settings.whisperModel,
                processors: settings.whisperThreads,
                threads: settings.whisperThreads * 4,
                whisperCpuOverride: settings.whisperCpuFallback,
                logger,
                googleCloudApiKey: settings.googleCloudApiKey,
                azureServiceRegion: settings.azureServiceRegion,
                azureSubscriptionKey: settings.azureSubscriptionKey,
                amazonTranscribeRegion: settings.amazonTranscribeRegion,
                amazonTranscribeAccessKeyId:
                  settings.amazonTranscribeAccessKeyId,
                amazonTranscribeSecretAccessKey:
                  settings.amazonTranscribeSecretAccessKey,
                amazonTranscribeBucketName: settings.amazonTranscribeBucketName,
                openAiApiKey: settings.openAiApiKey,
                openAiOrganization: settings.openAiOrganization,
                openAiBaseUrl: settings.openAiBaseUrl,
                openAiModelName: settings.openAiModelName,
                whisperServerUrl: settings.whisperServerUrl,
                whisperServerApiKey: settings.whisperServerApiKey,
                deepgramApiKey: settings.deepgramApiKey,
                deepgramModel: settings.deepgramModel,
                signal,
              },
            ),
          )
        }
      }

      if (stage === "SYNC_CHAPTERS") {
        await processTiming.timeAsync("sync", async () => {
          const markupFilepath = scratchPath(
            `storyteller-${randomUUID()}`,
            `${book.uuid}.epub`,
          )

          const settings = await getEffectiveSettings()
          const decisions = await getAlignmentDecisions(bookUuid)
          const readaloudFilepath = config?.repairReadaloud
            ? getInternalReadaloudFilepath(book)
            : getReadaloudFilepath(book, settings)
          if (
            config?.repairReadaloud &&
            !(await isInternalReadaloudPath(book, readaloudFilepath))
          ) {
            throw new Error(
              "Cannot repair a read-aloud outside its internal asset directory",
            )
          }
          const readaloudDirectory = dirname(readaloudFilepath)
          await mkdir(readaloudDirectory, { recursive: true })
          const stagedPath = join(
            readaloudDirectory,
            `.readaloud-${randomUUID()}.epub`,
          )
          await using cleanup = new AsyncDisposableStack()
          cleanup.defer(() => rm(stagedPath, { force: true }))

          using epub = await Epub.using(MemoryAdapter).from(
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
            book.ebook!.filepath,
          )
          const runLanguage = config?.language ?? book.language
          const locale = runLanguage
            ? new Intl.Locale(runLanguage)
            : ((await epub.getLanguage()) ?? new Intl.Locale("en-US"))

          const reportFilepath = getAlignmentReportFilepath(book)
          try {
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
            await markup(book.ebook!.filepath, markupFilepath, {
              onProgress: (p) => {
                onProgress(p * 0.15)
              },
              logger,
              granularity: settings.alignmentGranularity ?? "sentence",
              primaryLocale: locale,
            })

            signal.throwIfAborted()

            if (settings.aligner === "ctc") {
              await ctcAlign(
                markupFilepath,
                stagedPath,
                getEmissionsFilepath(book),
                getProcessedAudioFilepath(book),
                {
                  granularity: settings.alignmentGranularity ?? "sentence",
                  reportsPath: reportFilepath,
                  logger,
                  onProgress: (p) => {
                    onProgress(0.15 + p * 0.85)
                  },
                  primaryLocale: locale,
                  signal,
                  ...rangeBehaviourSettings(settings),
                  decisions,
                },
              )
            } else {
              await align(
                markupFilepath,
                stagedPath,
                getTranscriptionsFilepath(book),
                getProcessedAudioFilepath(book),
                {
                  granularity: "sentence",
                  reportsPath: reportFilepath,
                  logger,
                  onProgress: (p) => {
                    onProgress(0.15 + p * 0.85)
                  },
                  primaryLocale: locale,
                  signal,
                  ...rangeBehaviourSettings(settings),
                  decisions,
                },
              )
            }
          } finally {
            await rm(dirname(markupFilepath), { recursive: true, force: true })
          }
          await pendingProgress

          try {
            const reportJson = await readFile(reportFilepath, {
              encoding: "utf-8",
            })

            const { summary } = await createAlignmentReport({
              jobUuid,
              bookUuid,
              report: JSON.parse(reportJson) as AnyReport,
            })
            alignmentSummary = summary
          } catch (err) {
            logger.warn({
              msg: "Failed to persist alignment report",
              bookUuid,
              err,
            })
          }

          const alignmentMetadata = {
            alignedByStorytellerVersion: getCurrentVersion(),
            alignedAt: new Date().toISOString().replace(/\.\d+/, ""),
            alignedWith: formatTranscriptionEngineDetails(settings),
          }
          const { fingerprint, fileSize } = await publishValidatedReadaloud(
            stagedPath,
            readaloudFilepath,
            async () => {
              const extractedCover = await getExtractedCover(book, "audiobook")
              const audioCover = extractedCover
                ? new File(
                    [new Uint8Array(extractedCover.data)],
                    extractedCover.filename,
                  )
                : null

              logger.info(
                `Writing metadata to aligned readaloud file (title: ${book.title})`,
              )
              using readaloudEpub = await Epub.from(stagedPath)
              await writeMetadataToEpub(
                { ...book, ...alignmentMetadata },
                readaloudEpub,
                {
                  includeAlignmentMetadata: true,
                  ...(audioCover && { audioCover }),
                  format: "readaloud",
                },
              )
              await readaloudEpub.saveAndClose()
              signal.throwIfAborted()
            },
            book.readaloud?.fingerprint ?? null,
          )

          book = await updateBook(alignmentMetadata, {
            readaloud: {
              filepath: readaloudFilepath,
              fingerprint,
              fileSize,
              missing: false,
              status: "ALIGNED",
              currentStage: stage,
              stageProgress: 1,
              queuePosition: 0,
              restartPending: null,
            },
          })

          const shouldCleanCache = await getSetting("cleanCacheAfterReadaloud")

          if (shouldCleanCache) {
            logger.info("Cleaning up cache files after successful alignment")
            await deleteProcessed(book)
          }
        })
      }
      if (stage !== "SYNC_CHAPTERS") await pendingProgress
    } catch (e) {
      await pendingProgress
      if (signal.aborted) throw signal.reason

      logger.error({
        msg: `Encountered error while running task "${stage}" for book ${bookUuid}`,
        err: e,
      })

      await updateBook(null, {
        readaloud: {
          status: "ERROR",
          currentStage: stage,
          queuePosition: null,
          restartPending: null,
        },
      })

      if (e instanceof ReadaloudInspectionError) throw e
      return
    }
  }

  const summary = processTiming.summary()

  logger.info(formatSingleReport(summary, `Process Book: ${book.title}`))

  logger.info(`Completed synchronizing book ${bookRefForLog}`)

  return buildJobStats(summary, {
    audioDurationSeconds: book.audiobook?.duration ?? null,
    pageCount: book.ebook?.pageCount ?? null,
    alignment: alignmentSummary,
  })
}
