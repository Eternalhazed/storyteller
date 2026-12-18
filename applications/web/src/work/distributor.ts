import { mkdir, readFile, writeFile } from "node:fs/promises"
import { extname, join, resolve } from "node:path"
import { cwd } from "node:process"
import { MessageChannel } from "node:worker_threads"

import { AsyncMutex } from "@esfx/async-mutex"
import Piscina from "piscina"

import { type CallModel, XRAY_GENERATOR_VERSION } from "@storyteller/xray"

import { mapStorage } from "@/assets/bookMaps"
import { filepathFolder, pathBelongsTo } from "@/assets/library/paths"
import { setEbookImportHandler } from "@/assets/library/scanner/ebook-import"
import {
  releasePrefixAfterSettle,
  suppressPrefix,
} from "@/assets/library/scanner/write-intent"
import {
  getInternalReadaloudFilepath,
  getReadaloudFilepath,
  getXrayFilepath,
} from "@/assets/paths"
import { fillCoversForNewBook } from "@/coverAutoFill"
import {
  type BookRelationsUpdate,
  type BookUpdate,
  type BookWithRelations,
  type Readaloud,
  getBook,
  getBookOrThrow,
  getUnfinishedBookUuidsWithEbook,
  updateBook,
} from "@/database/books"
import {
  type DisplayJob,
  type Job,
  type JobType,
  getActiveJobForBook,
  getJob,
  getJobs,
  nowTimestamp,
  queueJobForBook,
  reorderActiveJobs,
  updateJob,
} from "@/database/jobs"
import { getSettings } from "@/database/settings"
import { XRAY_DIR } from "@/directories"
import { env } from "@/env"
import { queueJobNext } from "@/jobList"
import { ACTIVE_JOB_STATUSES } from "@/jobStatuses"
import { logger } from "@/logging"
import type { UUID } from "@/uuid"

import { enqueueBookMaps } from "./bookMaps/queue"
import type { JobStats } from "./jobStats"
import { type RunConfig, buildRunConfig } from "./runConfig"
import { lookUpSeriesForNewBook } from "./seriesLookup"
import { STAGE_ORDER } from "./stages"
import { getSyncStageWeights } from "./syncProgress"
import type processBook from "./worker"
import { type XraySourceReader, runXrayJob } from "./xray"

export type RestartMode =
  | false
  | "full"
  | "transcode"
  | "transcription"
  | "sync"

const MAX_CONCURRENT = 1
const WORKER_STOP_GRACE_MS = 30_000

export type ControlMessage = { type: "abort" }

type AbortIntent = "cancel" | "pause" | "requeue"

try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("onnxruntime-node")
} catch (err) {
  logger.error({ msg: "Failed to import onnx-runtime", err })
}

/**
 * Next.js app directory seems to have a bug where, in production,
 * a single module can be imported multiple times (breaking the module
 * cache) if it's depended on by different modules that end up in different
 * bundled chunks.
 *
 * This results in multiple instances of the module level values in this
 * module, all of which rely on being singletons to work correctly.
 */
declare global {
  // variables declared with const/let cannot be added to the global scope
  /* eslint-disable no-var */
  var jobControllers: Map<UUID, AbortController> | undefined
  var jobAbortIntents: Map<UUID, AbortIntent> | undefined
  var alignmentPiscina: Piscina | undefined
  var xrayJobControllers: Map<UUID, AbortController> | undefined
  var jobPumpMutex: AsyncMutex | undefined
  var jobFinalizationFailures: Set<UUID> | undefined
  /* eslint-enable no-var */
}

let controllers: Map<UUID, AbortController>
if (globalThis.jobControllers) {
  controllers = globalThis.jobControllers
} else {
  controllers = new Map()
  globalThis.jobControllers = controllers
}

let abortIntents: Map<UUID, AbortIntent>
if (globalThis.jobAbortIntents) {
  abortIntents = globalThis.jobAbortIntents
} else {
  abortIntents = new Map()
  globalThis.jobAbortIntents = abortIntents
}

const filename = join(cwd(), "work-dist", env.STORYTELLER_WORKER)

let alignmentPiscina: Piscina
if (globalThis.alignmentPiscina) {
  alignmentPiscina = globalThis.alignmentPiscina
} else {
  alignmentPiscina = new Piscina({
    filename,
    minThreads: 0,
    maxThreads: 1,
    idleTimeout: 30_000,
    // In dev, we don't bundle packages in the worker.
    // These flags allow us to import directly from the
    // source typescript files for our own packages (e.g. @storyteller/epub)
    ...(env.NODE_ENV === "development" && {
      env: {
        ...process.env,
        NODE_OPTIONS:
          "--disable-warning=ExperimentalWarning --experimental-transform-types",
      },
    }),
  })
  // A worker that fails to load must fail its job, not take the server down.
  alignmentPiscina.on("error", (err: unknown) => {
    logger.error({ msg: "Alignment worker failed", err })
  })
  globalThis.alignmentPiscina = alignmentPiscina
}

const xrayControllers = (globalThis.xrayJobControllers ??= new Map<
  UUID,
  AbortController
>())
const pumpMutex = (globalThis.jobPumpMutex ??= new AsyncMutex())
const finalizationFailures = (globalThis.jobFinalizationFailures ??=
  new Set<UUID>())

export function getJobAbortIntent(jobUuid: UUID) {
  return abortIntents.get(jobUuid)
}

export async function enqueueBookAlign(
  bookUuid: UUID,
  restart: RestartMode,
  overrides?: Partial<RunConfig>,
): Promise<DisplayJob> {
  const book = await getBookOrThrow(bookUuid)
  const settings = await getSettings()
  const config = buildRunConfig(settings, book.language ?? null, overrides)
  // A repair asks the worker to reuse every completed cache stage, even
  // when the failed readaloud row does not know which stage completed.
  const effectiveRestart = config.repairReadaloud
    ? "sync"
    : clampRestart(restart, book)
  const startStage = getStartStage(effectiveRestart, book)

  const { job, created } = await queueJobForBook({
    type: "book_align",
    bookUuid,
    restart: effectiveRestart,
    config,
  })
  if (!created) return job

  await updateJob(job.uuid, { stage: startStage })

  await updateBook(bookUuid, null, {
    readaloud: {
      status: "QUEUED",
      currentStage: startStage,
      queuePosition: job.position,
      restartPending: effectiveRestart || null,
    },
  })

  void pump()
  return job
}

export async function enqueueBookXray(bookUuid: UUID): Promise<DisplayJob> {
  const { job } = await queueJobForBook({
    type: "book_xray",
    bookUuid,
    restart: false,
    config: null,
  })
  // Only the X-Ray lane; alignment jobs have their own triggers.
  void pump(undefined, undefined, ["book_xray"])
  return job
}

/**
 * Whether a book's X-Ray file exists and was built by the current generation
 * rules. An unreadable file counts as missing, so it is rebuilt.
 */
async function hasCurrentXray(bookUuid: UUID): Promise<boolean> {
  try {
    const xray = JSON.parse(
      await readFile(getXrayFilepath(bookUuid), "utf8"),
    ) as { generator?: { version?: unknown } }
    return xray.generator?.version === XRAY_GENERATOR_VERSION
  } catch (error) {
    if (error instanceof SyntaxError) return false
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return false
    }
    throw error
  }
}

export async function maybeEnqueueBookXray(bookUuid: UUID): Promise<void> {
  try {
    const settings = await getSettings()
    if (!settings.xrayAutoGenerate || !settings.xrayAnthropicApiKey?.trim())
      return
    const book = await getBook(bookUuid)
    if (!book?.ebook?.filepath || book.ebook.missing) return
    if (await hasCurrentXray(bookUuid)) return
    await enqueueBookXray(bookUuid)
  } catch (error) {
    logger.warn({
      msg: "Failed to queue automatic X-Ray generation",
      bookUuid,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/** Records the generation rules the last library-wide pass ran under. */
const BACKFILL_MARKER = join(XRAY_DIR, "backfill-version")

/**
 * Queue X-Ray for every book that lacks a current one: books added before
 * automatic generation was turned on, books that failed, and books built by
 * older generation rules. Books everyone has finished reading are skipped;
 * they keep the X-Ray they have, and one can still be requested by hand.
 *
 * Runs once per version of the rules, not at every start, so a book that
 * cannot be read is retried when the rules change rather than on every
 * restart.
 */
export async function backfillXray(): Promise<void> {
  try {
    const settings = await getSettings()
    if (!settings.xrayAutoGenerate || !settings.xrayAnthropicApiKey?.trim())
      return

    const done = await readFile(BACKFILL_MARKER, "utf8").catch(
      (error: unknown) => {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        ) {
          return null
        }
        throw error
      },
    )
    if (done?.trim() === String(XRAY_GENERATOR_VERSION)) return

    const bookUuids = await getUnfinishedBookUuidsWithEbook()
    let queued = 0
    for (const bookUuid of bookUuids) {
      if (await hasCurrentXray(bookUuid)) continue
      await enqueueBookXray(bookUuid)
      queued++
    }
    await mkdir(XRAY_DIR, { recursive: true })
    await writeFile(BACKFILL_MARKER, `${XRAY_GENERATOR_VERSION}\n`)
    logger.info({
      msg: "Queued X-Ray for books without a current one",
      queued,
      generatorVersion: XRAY_GENERATOR_VERSION,
    })
  } catch (error) {
    logger.warn({
      msg: "Failed to queue X-Ray for the library",
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

mapStorage.enqueue = enqueueBookMaps

// A new book first gets its series (so it lands in the right series, or
// starts one), then its X-Ray. A cover for any side that came without one is
// looked up alongside, without holding up the scan.
setEbookImportHandler(async (bookUuid) => {
  void enqueueBookMaps(bookUuid)
  await lookUpSeriesForNewBook(bookUuid)
  await maybeEnqueueBookXray(bookUuid)
  void fillCoversForNewBook(bookUuid)
})

/** Restarts a sync may be running through before it is failed instead. */
const MAX_INTERRUPTIONS = 2

/**
 * Run once at server start, before the queue is pumped. Syncs that were
 * queued or running when the server stopped are picked up again, a running
 * one from the stage it reached; paused and cancelled ones stay as they are.
 * A sync that was running through two restarts in a row is failed instead,
 * so one bad book cannot crash-loop the server. Retrying it stays manual.
 */
export async function recoverInterruptedAlignJobs(): Promise<void> {
  const running = await getJobs({ statuses: ["RUNNING"], type: "book_align" })
  for (const job of running) {
    const interruptedCount = job.interruptedCount + 1
    if (interruptedCount < MAX_INTERRUPTIONS) {
      await updateJob(job.uuid, { interruptedCount })
      logger.info({
        msg: "Resuming a sync that was running when the server stopped",
        jobUuid: job.uuid,
        bookUuid: job.bookUuid,
      })
      continue
    }

    await updateJob(job.uuid, {
      status: "ERROR",
      interruptedCount,
      finishedAt: nowTimestamp(),
      error: `Stopped by ${interruptedCount} server restarts in a row while running`,
    })
    if (job.bookUuid) {
      await updateBook(job.bookUuid, null, {
        readaloud: {
          status: "ERROR",
          currentStage: job.stage ?? "SPLIT_TRACKS",
          queuePosition: null,
          restartPending: null,
        },
      })
    }
    logger.error({
      msg: "Failed a sync that was running through repeated server restarts",
      jobUuid: job.uuid,
      bookUuid: job.bookUuid,
    })
  }
}

async function claimNextJob(
  type: JobType,
): Promise<{ job: Job; resumed: boolean } | undefined> {
  await pumpMutex.lock()
  try {
    const lane = type === "book_xray" ? xrayControllers : controllers
    if (lane.size >= MAX_CONCURRENT) return undefined

    const next = (
      await getJobs({
        statuses: ["QUEUED", "RUNNING"],
        type,
      })
    ).find((job) => !finalizationFailures.has(job.uuid))
    if (!next) return undefined

    const abortController = new AbortController()
    lane.set(next.uuid, abortController)
    try {
      const job = await updateJob(next.uuid, {
        status: "RUNNING",
        startedAt:
          type === "book_xray"
            ? (next.startedAt ?? nowTimestamp())
            : nowTimestamp(),
        error: null,
        ...(type === "book_align" && {
          stage: null,
          progress: 0,
          progressEstimate: {
            weights:
              next.progressEstimate?.weights ?? (await getSyncStageWeights()),
            startStage: null,
          },
        }),
      })
      return { job, resumed: next.startedAt !== null }
    } catch (error) {
      lane.delete(next.uuid)
      throw error
    }
  } finally {
    pumpMutex.unlock()
  }
}

export async function pump(
  callModel?: CallModel,
  readSource?: XraySourceReader,
  lanes: readonly JobType[] = ["book_align", "book_xray"],
): Promise<void> {
  const running: Promise<void>[] = []
  for (const type of lanes) {
    let claimed: { job: Job; resumed: boolean } | undefined
    try {
      claimed = await claimNextJob(type)
    } catch (error) {
      logger.error({
        msg: "Failed to claim a queued job",
        type,
        error: error instanceof Error ? error.message : String(error),
      })
      continue
    }
    if (!claimed) continue
    const { job, resumed } = claimed
    const lane = type === "book_xray" ? xrayControllers : controllers
    running.push(
      runJob(job, resumed, callModel, readSource)
        .catch(async (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error)
          logger.error({
            msg: "Job runner failed",
            jobUuid: job.uuid,
            type,
            error: message,
          })
          const intent = abortIntents.get(job.uuid)
          try {
            await updateJob(job.uuid, {
              status:
                intent === "pause"
                  ? "PAUSED"
                  : intent === "cancel"
                    ? "CANCELED"
                    : intent === "requeue"
                      ? "QUEUED"
                      : "ERROR",
              finishedAt:
                intent === "pause" || intent === "requeue"
                  ? null
                  : nowTimestamp(),
              error: intent ? null : message,
            })
          } catch (writeError) {
            // Do not immediately reclaim a RUNNING row whose final write failed.
            finalizationFailures.add(job.uuid)
            logger.error({
              msg: "Failed to record the job runner failure",
              jobUuid: job.uuid,
              error:
                writeError instanceof Error
                  ? writeError.message
                  : String(writeError),
            })
          }
        })
        .finally(() => {
          lane.delete(job.uuid)
          abortIntents.delete(job.uuid)
          void pump(callModel, readSource, lanes)
        }),
    )
  }
  await Promise.all(running)
}

async function runJob(
  job: Job,
  resumed: boolean,
  callModel?: CallModel,
  readSource?: XraySourceReader,
): Promise<void> {
  if (job.type === "book_xray") {
    const controller = xrayControllers.get(job.uuid)
    if (!controller) return
    await runXrayJob(job, {
      callModel,
      readSource,
      signal: controller.signal,
      getAbortIntent: () =>
        abortIntents.get(job.uuid) === "pause" ? "pause" : "cancel",
    })
    return
  }
  if (!job.bookUuid) {
    logger.error(`Job ${job.uuid} is not a runnable book_align job`)
    await updateJob(job.uuid, { status: "ERROR", error: "invalid job" })
    return
  }

  const bookUuid = job.bookUuid
  const abortController = controllers.get(job.uuid)
  if (!abortController) return

  const book = await getBookOrThrow(bookUuid)

  const filePaths = [
    book.ebook?.filepath,
    book.audiobook?.filepath,
    book.readaloud?.filepath,
  ]
    .filter((filepath) => filepath != undefined)
    .map((filepath) => resolve(filepath))

  const dirs = filePaths.filter((dir) => !extname(dir))
  const realFilePaths = filePaths.filter(
    (path) => !dirs.some((dir) => pathBelongsTo(dir, path)),
  )
  const toSupress = [...dirs, ...realFilePaths]

  if (book.ebook?.filepath) {
    try {
      toSupress.push(
        job.config?.repairReadaloud
          ? getInternalReadaloudFilepath(book)
          : getReadaloudFilepath(book, await getSettings()),
      )
    } catch (err) {
      logger.warn({
        msg: "Failed to predict readaloud filepath for suppression",
        bookUuid,
        err,
      })
    }
  }

  const refreshSuppression = () => {
    for (const fp of toSupress) suppressPrefix(fp)
  }

  const { port1, port2 } = new MessageChannel()

  const terminate = new AbortController()
  let terminateTimer: NodeJS.Timeout | undefined
  abortController.signal.addEventListener(
    "abort",
    () => {
      port2.postMessage({ type: "abort" } satisfies ControlMessage)
      terminateTimer = setTimeout(() => {
        logger.warn(
          `Worker for job ${job.uuid} did not stop within ${WORKER_STOP_GRACE_MS}ms, terminating it`,
        )
        terminate.abort()
      }, WORKER_STOP_GRACE_MS)
    },
    { once: true },
  )

  port2.on(
    "message",
    async (message: {
      requestId: UUID
      update: BookUpdate | null
      relations: BookRelationsUpdate
      runStart?: boolean
    }) => {
      refreshSuppression()

      if (message.relations.readaloud?.filepath) {
        toSupress.push(message.relations.readaloud.filepath)
      }

      const updated = await updateBook(
        bookUuid,
        message.update,
        message.relations,
      )

      const readaloud = message.relations.readaloud
      if (readaloud) {
        await updateJob(job.uuid, {
          stage: readaloud.currentStage,
          progress: readaloud.stageProgress,
          ...(message.runStart &&
            job.progressEstimate && {
              progressEstimate: {
                ...job.progressEstimate,
                startStage: readaloud.currentStage,
              },
            }),
        })
      }

      port2.postMessage({ requestId: message.requestId, book: updated })
    },
  )

  refreshSuppression()

  try {
    const stats = (await alignmentPiscina.run(
      {
        jobUuid: job.uuid,
        bookUuid,
        restart: resumed ? false : (job.restart ?? false),
        config: job.config,
        port: port1,
      } satisfies Parameters<typeof processBook>[0],
      { transferList: [port1] as never, signal: terminate.signal },
    )) as JobStats | undefined

    const finished = await getBookOrThrow(bookUuid)

    if (finished.readaloud?.status === "ERROR") {
      logger.error(
        `Processing for "${finished.title}" (${bookUuid}) failed during ${finished.readaloud.currentStage}. See the error log above for details.`,
      )
      await updateJob(job.uuid, {
        status: "ERROR",
        finishedAt: nowTimestamp(),
        error: `failed during ${finished.readaloud.currentStage}`,
      })
      return
    }

    if (!finished.readaloud?.filepath) {
      throw new Error(
        `Processing completed for "${finished.title}" (${bookUuid}) but no aligned file was produced. This is likely a bug.`,
      )
    }

    const { scan } = await import("@/assets/library/scanner/scan")
    await scan({
      source: "readaloud-creation",
      request: {
        kind: "candidates",
        candidates: [
          {
            filepath: finished.readaloud.filepath,
            format: "readaloud",
            existingBook: finished,
            folder: filepathFolder(finished.readaloud.filepath),
          },
        ],
      },
      options: { concurrency: 1, force: true },
      signal: AbortSignal.timeout(10000),
    })

    await updateJob(job.uuid, {
      status: "DONE",
      progress: 1,
      finishedAt: nowTimestamp(),
      stats: stats ?? undefined,
    })
    await maybeEnqueueBookXray(bookUuid)
  } catch (err) {
    if (
      abortController.signal.aborted ||
      (err instanceof Error && err.name === "AbortError")
    ) {
      const intent = abortIntents.get(job.uuid) ?? "cancel"
      const current = await getBookOrThrow(bookUuid)
      const stage = current.readaloud?.currentStage ?? "SPLIT_TRACKS"
      const requeued = intent === "requeue"
      const position = requeued
        ? ((await getJob(job.uuid))?.position ?? job.position)
        : null

      logger.info(`Processing for job ${job.uuid} ${intent}d by user`)

      await updateBook(bookUuid, null, {
        readaloud: {
          status: requeued ? "QUEUED" : "STOPPED",
          currentStage: stage,
          queuePosition: position,
          restartPending: null,
        },
      })

      await updateJob(job.uuid, {
        status:
          intent === "pause" ? "PAUSED" : requeued ? "QUEUED" : "CANCELED",
        stage,
        finishedAt: intent === "cancel" ? nowTimestamp() : null,
      })
      return
    }

    const current = await getBookOrThrow(bookUuid)
    await updateBook(bookUuid, null, {
      readaloud: {
        status: "ERROR",
        currentStage: current.readaloud?.currentStage ?? "SPLIT_TRACKS",
        queuePosition: null,
        restartPending: null,
      },
    })

    await updateJob(job.uuid, {
      status: "ERROR",
      finishedAt: nowTimestamp(),
      error: err instanceof Error ? err.message : String(err),
    })

    logger.error(`Processing for job ${job.uuid} failed unexpectedly`)
    logger.error(err)
  } finally {
    clearTimeout(terminateTimer)
    for (const fp of toSupress) releasePrefixAfterSettle(fp)
  }
}

export async function cancelJob(jobUuid: UUID): Promise<void> {
  const job = await getJob(jobUuid)
  if (!job) return

  const lane = job.type === "book_xray" ? xrayControllers : controllers
  const controller = lane.get(jobUuid)
  if (controller) {
    abortIntents.set(jobUuid, "cancel")
    controller.abort()
    return
  }

  await updateJob(jobUuid, { status: "CANCELED", finishedAt: nowTimestamp() })
  finalizationFailures.delete(jobUuid)
  if (job.type === "book_align" && job.bookUuid) {
    await updateBook(job.bookUuid, null, {
      readaloud: {
        status: "STOPPED",
        currentStage: job.stage ?? "SPLIT_TRACKS",
        queuePosition: null,
        restartPending: null,
      },
    })
  }
  void pump()
}

export async function pauseJob(jobUuid: UUID): Promise<void> {
  const job = await getJob(jobUuid)
  if (!job) return

  const lane = job.type === "book_xray" ? xrayControllers : controllers
  const controller = lane.get(jobUuid)
  if (controller) {
    abortIntents.set(jobUuid, "pause")
    controller.abort()
    return
  }

  if (job.status === "QUEUED") {
    await updateJob(jobUuid, { status: "PAUSED" })
  }
}

export async function resumeJob(jobUuid: UUID): Promise<void> {
  const job = await getJob(jobUuid)
  if (!job || job.status !== "PAUSED") return

  await updateJob(jobUuid, { status: "QUEUED", finishedAt: null })
  finalizationFailures.delete(jobUuid)
  const active = await getJobs({
    statuses: ACTIVE_JOB_STATUSES,
    type: job.type,
  })
  const order = queueJobNext(active, jobUuid)
  await reorderActiveJobs(order)
  if (job.type === "book_align" && job.bookUuid) {
    await updateBook(job.bookUuid, null, {
      readaloud: {
        status: "QUEUED",
        currentStage: job.stage ?? "SPLIT_TRACKS",
        queuePosition: order.indexOf(jobUuid),
      },
    })
  }
  void pump()
}

export async function reorderJobs(orderedUuids: UUID[]): Promise<void> {
  const active = await getJobs({ statuses: ACTIVE_JOB_STATUSES })
  await reorderActiveJobs(orderedUuids)

  const running = active.find(
    (job) => job.type === "book_align" && job.status === "RUNNING",
  )
  if (!running) {
    void pump()
    return
  }

  const queued = new Set(
    active
      .filter((job) => job.type === "book_align" && job.status === "QUEUED")
      .map((job) => job.uuid),
  )
  const ahead = orderedUuids.slice(0, orderedUuids.indexOf(running.uuid))
  if (!ahead.some((uuid) => queued.has(uuid))) return

  const controller = controllers.get(running.uuid)
  if (!controller) return

  abortIntents.set(running.uuid, "requeue")
  controller.abort()
}

export async function cancelProcessing(bookUuid: UUID): Promise<void> {
  const job = await getActiveJobForBook(bookUuid, "book_align")
  if (job) await cancelJob(job.uuid)
}

export async function startProcessing(
  bookUuid: UUID,
  restart: RestartMode,
): Promise<void> {
  await enqueueBookAlign(bookUuid, restart)
}

function clampRestart(
  restart: RestartMode,
  book: BookWithRelations,
): RestartMode {
  if (restart === false || restart === "full" || restart === "transcode")
    return restart

  const bookStage = book.readaloud?.currentStage ?? "SPLIT_TRACKS"
  const targetStage: Readaloud["currentStage"] =
    restart === "transcription" ? "TRANSCRIBE_CHAPTERS" : "SYNC_CHAPTERS"

  if (STAGE_ORDER[targetStage] > STAGE_ORDER[bookStage]) return false

  return restart
}

function getStartStage(
  restart: RestartMode,
  book: BookWithRelations,
): Readaloud["currentStage"] {
  if (restart === "full" || restart === "transcode") return "SPLIT_TRACKS"
  if (restart === "transcription") return "TRANSCRIBE_CHAPTERS"
  if (restart === "sync") return "SYNC_CHAPTERS"
  return book.readaloud?.currentStage ?? "SPLIT_TRACKS"
}
