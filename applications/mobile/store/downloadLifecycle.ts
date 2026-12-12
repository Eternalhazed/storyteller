export type DownloadFormat = "ebook" | "audiobook" | "readaloud"

export type DownloadTarget = {
  bookUuid: string
  format: DownloadFormat
}

export type DownloadPhase = "downloading" | "preparing" | "cancelling"

export type BookDownloadActivity = DownloadTarget & {
  phase: DownloadPhase
}

export type DownloadTask = DownloadTarget & {
  readonly phase: DownloadPhase
  isCancelled: () => boolean
  setCancelTransfer: (cancel: () => Promise<unknown>) => void
  prepare: () => boolean
  cancel: () => Promise<unknown>
  finish: () => void
}

export function createDownloadLifecycle() {
  let active: DownloadTask | null = null
  const cancelling = new Set<string>()
  const removing = new Set<string>()
  const key = (target: DownloadTarget) => `${target.bookUuid}:${target.format}`

  function begin(target: DownloadTarget): DownloadTask | null {
    if (active || cancelling.has(key(target)) || removing.has(key(target)))
      return null

    let phase: DownloadPhase = "downloading"
    let cancelTransfer: (() => Promise<unknown>) | undefined
    // Native Promise implementations do not all support Promise.withResolvers.
    let resolveSettled!: () => void
    const settled = new Promise<void>((resolve) => {
      resolveSettled = resolve
    })

    const task: DownloadTask = {
      ...target,
      get phase() {
        return phase
      },
      isCancelled() {
        return phase === "cancelling"
      },
      setCancelTransfer(cancel: () => Promise<unknown>) {
        cancelTransfer = cancel
      },
      prepare() {
        if (phase !== "downloading") return false
        phase = "preparing"
        return true
      },
      cancel() {
        phase = "cancelling"
        if (!cancelTransfer) return settled
        return Promise.resolve()
          .then(() => cancelTransfer!())
          .finally(() => settled)
      },
      finish() {
        if (active === task) active = null
        resolveSettled()
      },
    }
    active = task
    return task
  }

  return {
    begin,
    get active() {
      return active
    },
    isCancelling(target: DownloadTarget) {
      return cancelling.has(key(target))
    },
    isReserved(target: DownloadTarget) {
      return cancelling.has(key(target)) || removing.has(key(target))
    },
    async withRemoval(
      {
        bookUuid,
        format,
      }: { bookUuid: string; format?: DownloadFormat | undefined },
      remove: () => Promise<void>,
    ) {
      const keys = format
        ? [key({ bookUuid, format })]
        : (["ebook", "audiobook", "readaloud"] as const).map((format) =>
            key({ bookUuid, format }),
          )
      if (
        (active && keys.includes(key(active))) ||
        keys.some((id) => removing.has(id) || cancelling.has(id))
      )
        return false

      for (const id of keys) removing.add(id)
      try {
        await remove()
        return true
      } finally {
        for (const id of keys) removing.delete(id)
      }
    },
    async cancel(
      target: DownloadTarget,
      removeFiles: () => Promise<void>,
      onCancelling: () => void,
    ) {
      const ownsTarget =
        active?.bookUuid === target.bookUuid && active.format === target.format
      const task = ownsTarget ? active : null
      if (task?.phase === "preparing") return false
      if (cancelling.has(key(target)) || removing.has(key(target))) return false

      // Reserve queued targets too, so the queue cannot start one during cleanup.
      cancelling.add(key(target))
      try {
        onCancelling()
        try {
          if (task) await task.cancel()
        } finally {
          // The task settles before cancellation resolves, even if native
          // cancellation fails, so no writer still owns these files.
          await removeFiles()
        }
        return true
      } finally {
        cancelling.delete(key(target))
      }
    },
  }
}

export const downloadLifecycle = createDownloadLifecycle()

export type DownloadQueueResult =
  | "processed"
  | "empty"
  | "blocked"
  | { skip: DownloadTarget }

export function createDownloadQueue<Context>(
  processNext: (
    context: Context,
    skipped: readonly DownloadTarget[],
  ) => Promise<DownloadQueueResult>,
) {
  let running = false
  let enabled = false
  let generation = 0

  return async (context: Context, resume = false) => {
    if (resume) enabled = true
    generation += 1
    if (!enabled || running) return

    running = true
    const skipped: DownloadTarget[] = []
    try {
      while (true) {
        const observedGeneration = generation
        const result = await processNext(context, skipped)
        // Reconsider skipped targets if a cleanup or account change completed
        // while the SELECT or transfer was in flight.
        if (observedGeneration !== generation) {
          skipped.length = 0
          continue
        }
        if (typeof result === "object") {
          skipped.push(result.skip)
          continue
        }
        if (result === "processed") continue
        if (result === "empty" && !skipped.length) enabled = false
        break
      }
    } finally {
      running = false
    }
  }
}
