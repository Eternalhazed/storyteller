import { type DownloadFormat } from "@/store/downloadLifecycle"
import { type UUID } from "@/uuid"

export type BookFormat = { bookUuid: UUID; format: DownloadFormat }
export type BookRemoval = {
  bookUuid: UUID
  format?: DownloadFormat | undefined
}

export function matchesBookFormat(target: BookRemoval, active: BookFormat) {
  return (
    active.bookUuid === target.bookUuid &&
    (!target.format || active.format === target.format)
  )
}

// Native loading and seeking are not abortable. Let an old operation settle
// before a newer open or file removal uses the same player/publication.
export function createBookOperations() {
  let pending: Promise<unknown> | undefined
  return async function run<T>(operation: () => Promise<T>): Promise<T> {
    const next = pending ? pending.then(operation, operation) : operation()
    pending = next
    try {
      return await next
    } finally {
      if (pending === next) pending = undefined
    }
  }
}

export const runBookOperation = createBookOperations()
