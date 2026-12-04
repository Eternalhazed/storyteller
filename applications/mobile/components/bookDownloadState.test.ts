import assert from "node:assert/strict"
import { test } from "vitest"

import { getBookDownloadState, getReadaloudRowState } from "./bookDownloadState"

const book = {
  uuid: "book",
  serverUuid: "server",
  ebook: { downloadStatus: "NONE", downloadProgress: 0 },
} as const

const transfer = {
  bookUuid: book.uuid,
  format: "ebook",
  phase: "downloading",
} as const

test("100% transfer remains cancellable downloading until the runtime starts preparing", () => {
  const downloadedBytes = {
    ...book,
    ebook: { downloadStatus: "DOWNLOADING", downloadProgress: 100 },
  } as const
  const transferring = getBookDownloadState(downloadedBytes, "ebook", transfer)
  assert.equal(transferring.label, "Downloading 100%")
  assert.equal(transferring.action, "cancel")

  const preparing = getBookDownloadState(downloadedBytes, "ebook", {
    ...transfer,
    phase: "preparing",
  })
  assert.equal(preparing.label, "Preparing")
  assert.equal(preparing.action, null)
  assert.equal(preparing.progress, null)
})

test("preparing follows the runtime even when the final progress callback was not 100%", () => {
  const state = getBookDownloadState(
    {
      ...book,
      ebook: { downloadStatus: "DOWNLOADING", downloadProgress: 72 },
    },
    "ebook",
    { ...transfer, phase: "preparing" },
  )
  assert.equal(state.status, "preparing")
  assert.equal(state.action, null)
})

test("pending records after a restart are queued with an explicit resume action", () => {
  for (const downloadStatus of ["QUEUED", "DOWNLOADING", "PAUSED"] as const) {
    const pending = {
      ...book,
      ebook: { downloadStatus, downloadProgress: 100 },
    }
    const state = getBookDownloadState(pending, "ebook", null)
    assert.equal(state.actionLabel, "Cancel download")
    assert.equal(state.canResume, true)
    assert.equal(state.label, "Queued")
    assert.equal(state.progress, null)
  }
})

test("a queued format can be cancelled without cancelling the other active book", () => {
  const state = getBookDownloadState(
    {
      ...book,
      ebook: { downloadStatus: "QUEUED", downloadProgress: 0 },
    },
    "ebook",
    { ...transfer, bookUuid: "another-book" },
  )
  assert.equal(state.label, "Queued")
  assert.equal(state.action, "cancel")
})

test("only parsed and downloaded formats are available offline", () => {
  const state = getBookDownloadState(
    {
      ...book,
      ebook: { downloadStatus: "DOWNLOADED", downloadProgress: 100 },
    },
    "ebook",
    null,
  )
  assert.equal(state.label, "Available offline")
  assert.equal(state.action, "remove")

  const preparing = getBookDownloadState(
    {
      ...book,
      ebook: { downloadStatus: "DOWNLOADED", downloadProgress: 100 },
    },
    "ebook",
    { ...transfer, phase: "preparing" },
  )
  assert.equal(preparing.status, "preparing")
  assert.equal(preparing.action, null)
})

test("failed formats offer retry while cancellation never offers another action", () => {
  const state = getBookDownloadState(
    {
      ...book,
      ebook: { downloadStatus: "ERROR", downloadProgress: 83 },
    },
    "ebook",
    null,
  )
  assert.equal(state.label, "Failed")
  assert.equal(state.actionLabel, "Try again")

  const cancelling = getBookDownloadState(book, "ebook", {
    ...transfer,
    phase: "cancelling",
  })
  assert.equal(cancelling.label, "Cancelling…")
  assert.equal(cancelling.action, null)
})

test("progress is finite and bounded", () => {
  for (const [downloadProgress, expected] of [
    [NaN, 0],
    [Infinity, 0],
    [-1, 0],
    [101, 100],
    [12.6, 13],
  ]) {
    const state = getBookDownloadState(
      {
        ...book,
        ebook: { ...book.ebook, downloadProgress: downloadProgress! },
      },
      "ebook",
      transfer,
    )
    assert.equal(state.progress, expected)
  }
})

test("local-only and unavailable formats cannot offer downloads or retries", () => {
  assert.equal(
    getBookDownloadState({ ...book, serverUuid: null }, "ebook", null).action,
    null,
  )
  assert.equal(
    getBookDownloadState(
      {
        ...book,
        serverUuid: null,
        ebook: { downloadStatus: "ERROR", downloadProgress: 0 },
      },
      "ebook",
      null,
    ).action,
    null,
  )

  const readaloud = {
    ...book,
    readaloud: {
      status: "ALIGNED",
      downloadStatus: "DOWNLOADED",
      downloadProgress: 100,
    },
  } as const
  assert.equal(getBookDownloadState(readaloud, "ebook", null).action, null)
  assert.equal(
    getBookDownloadState(
      {
        ...readaloud,
        readaloud: {
          ...readaloud.readaloud,
          status: "PROCESSING",
          downloadStatus: "NONE",
        },
      },
      "readaloud",
      null,
    ).action,
    null,
  )
  const localDownload = getBookDownloadState(
    {
      ...book,
      serverUuid: null,
      ebook: { downloadStatus: "DOWNLOADED", downloadProgress: 100 },
    },
    "ebook",
    null,
  )
  assert.equal(localDownload.label, "Available offline")
  assert.equal(localDownload.actionLabel, "Delete local book")
})

const pair = {
  ...book,
  audiobook: { downloadStatus: "DOWNLOADED", downloadProgress: 100 },
} as const
const present = { missing: false, filepath: "format" }
const serverPair = {
  ebook: present,
  audiobook: present,
  readaloud: null,
  processingJob: null,
}
const narration = {
  status: "CREATED",
  currentStage: "SPLIT_TRACKS",
  stageProgress: 0,
  queuePosition: null,
  fingerprint: "original",
} as const
const runningJob = {
  uuid: "job",
  status: "RUNNING",
  stage: "TRANSCRIBE_CHAPTERS",
  progress: 0.26,
  position: 2,
  error: null,
  startedAt: "now",
} as const

test("the read-along row needs a server pair or a read-along record", () => {
  assert.equal(getReadaloudRowState(book, undefined, null, null), null)
  assert.equal(
    getReadaloudRowState(pair, serverPair, null, null)?.label,
    "Not synced",
  )
  const orphan = { ...serverPair, audiobook: null, readaloud: narration }
  assert.equal(
    getReadaloudRowState(book, orphan, null, null)?.label,
    "Not synced",
  )
})

test("aligned narration shows device download state and actions", () => {
  const server = {
    ...serverPair,
    readaloud: { ...narration, status: "ALIGNED" },
  }
  assert.equal(
    getReadaloudRowState(pair, server, null, null)?.action,
    "download",
  )
  const offline = {
    ...pair,
    readaloud: {
      status: "ALIGNED",
      downloadStatus: "DOWNLOADED",
      downloadProgress: 100,
    },
  } as const
  const state = getReadaloudRowState(offline, server, null, null)
  assert.equal(state?.label, "On this device")
  assert.equal(state?.action, "remove")
})

test("shows queue position only when available, and honors a paused job", () => {
  const queued = {
    ...serverPair,
    readaloud: { ...narration, status: "QUEUED" },
  }
  assert.equal(
    getReadaloudRowState(pair, queued, null, null)?.label,
    "Waiting in queue",
  )
  const waiting = getReadaloudRowState(
    pair,
    {
      ...queued,
      processingJob: { ...runningJob, status: "QUEUED" },
    },
    null,
    null,
  )
  assert.equal(waiting?.label, "Waiting in queue · position 3")
  const paused = getReadaloudRowState(
    pair,
    {
      ...queued,
      processingJob: { ...runningJob, status: "PAUSED", etaSeconds: 2_400 },
    },
    null,
    null,
  )
  assert.equal(paused?.label, "Paused")
  assert.equal(paused?.detail, undefined)
})

test("the read-along row shows server overall progress, step and ETA together", () => {
  const progress = {
    overall: 0.62,
    stageLabel: "Transcribing",
    etaSeconds: 2_400,
  }
  const readaloud = { ...narration, status: "PROCESSING" }
  const rows = [
    {
      ...serverPair,
      readaloud,
      processingJob: { ...runningJob, ...progress },
    },
    { ...serverPair, readaloud, legacySync: progress },
  ]
  for (const server of rows) {
    const state = getReadaloudRowState(pair, server, null, null)
    assert.equal(
      state?.label,
      "Syncing narration 62% · Transcribing · about 40 min left",
    )
    assert.equal(state?.progress, 62)
    assert.equal(state?.detail, undefined)

    const repairing = getReadaloudRowState(pair, server, null, {
      outcome: "repairing",
      reason: "sync-failed",
      fingerprint: null,
      downloadAfterRepair: true,
      message: "Narration repair is queued.",
    })
    assert.equal(repairing?.label, state?.label)
    assert.equal(repairing?.progress, 62)
    assert.equal(repairing?.detail, "Narration repair is queued.")
    assert.equal(repairing?.action, "cancel-repair")
  }
})

test("sync failures show a shortened server error and legacy rows still offer manual repair", () => {
  const failed = {
    ...serverPair,
    readaloud: { ...narration, status: "ERROR", stageProgress: 1.1 },
  }
  const legacy = getReadaloudRowState(pair, failed, null, null)
  assert.equal(legacy?.label, "Sync failed")
  assert.equal(legacy?.detail, undefined)
  assert.equal(legacy?.action, "repair")
  assert.equal(legacy?.actionLabel, "Retry narration sync")
  const error = "Could not transcribe.\n" + "x".repeat(200)
  const detail = getReadaloudRowState(
    pair,
    {
      ...failed,
      processingJob: { ...runningJob, status: "ERROR", error },
    },
    null,
    null,
  )?.detail
  assert.equal(detail?.length, 180)
  assert.ok(detail?.startsWith("Could not transcribe. "))
  assert.ok(detail?.endsWith("…"))
})

test("a read-along device failure preserves standalone device state and respects repair outcomes", () => {
  const failed = {
    ...pair,
    readaloud: {
      status: "ALIGNED",
      downloadStatus: "ERROR",
      downloadProgress: 100,
    },
  } as const
  const server = {
    ...serverPair,
    readaloud: { ...narration, status: "ALIGNED" },
  }
  const feedback = {
    reason: "device-error",
    fingerprint: "original",
    downloadAfterRepair: true,
    message: "The server's read-aloud passed its checks.",
  } as const
  const device = getReadaloudRowState(failed, server, null, {
    ...feedback,
    outcome: "device",
  })
  assert.equal(device?.label, feedback.message)
  assert.equal(device?.action, null)
  assert.equal(
    getBookDownloadState(failed, "audiobook", null).status,
    "downloaded",
  )
  assert.equal(getBookDownloadState(failed, "ebook", null).action, "download")
  for (const outcome of ["requesting", "fixed", "repairing"] as const) {
    const state = getReadaloudRowState(failed, server, null, {
      ...feedback,
      outcome,
    })
    assert.equal(state?.label, "Repairing narration")
    assert.equal(state?.action, "cancel-repair")
  }
  const unavailable = {
    ...feedback,
    outcome: "unavailable",
    message: "Repair budget used.",
  } as const
  assert.equal(
    getReadaloudRowState(failed, server, null, unavailable)?.action,
    "repair",
  )
  assert.equal(
    getReadaloudRowState(failed, server, null, {
      ...unavailable,
      reason: "sync-failed",
    })?.action,
    null,
  )
  assert.equal(
    getReadaloudRowState(failed, server, null, {
      ...feedback,
      outcome: "unavailable",
    })?.actionLabel,
    "Retry narration sync",
  )
  const repaired = getReadaloudRowState(pair, server, null, {
    ...feedback,
    outcome: "repaired",
    message: "The server fixed the read-aloud. Download it again.",
  })
  assert.equal(repaired?.action, "download")
  assert.equal(
    repaired?.detail,
    "The server fixed the read-aloud. Download it again.",
  )
})

test("older servers do not show a misleading current-stage percent or a client ETA", () => {
  const readaloud = { ...narration, status: "PROCESSING" }
  const rows = [
    { ...serverPair, readaloud, processingJob: runningJob },
    { ...serverPair, readaloud },
    {
      ...serverPair,
      readaloud,
      processingJob: { ...runningJob, overall: 0.62 },
    },
  ]
  const expected = [
    { label: "Syncing narration", progress: null },
    { label: "Syncing narration", progress: null },
    { label: "Syncing narration 62%", progress: 62 },
  ]
  rows.forEach((server, index) => {
    const state = getReadaloudRowState(pair, server, null, null)
    assert.equal(state?.label, expected[index]?.label)
    assert.equal(state?.progress, expected[index]?.progress)
    assert.equal(state?.detail, undefined)
  })
})
