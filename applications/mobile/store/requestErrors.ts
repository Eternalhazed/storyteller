import { type FetchBaseQueryError } from "@reduxjs/toolkit/query"

export function requestErrorStatus(error: unknown) {
  if (error && typeof error === "object" && "status" in error) {
    const fetchError = error as FetchBaseQueryError
    return fetchError.status === "PARSING_ERROR"
      ? fetchError.originalStatus
      : fetchError.status
  }
  return undefined
}

export function requestErrorCode(error: unknown) {
  if (!error || typeof error !== "object" || !("data" in error))
    return undefined
  const { data } = error
  if (data && typeof data === "object" && "code" in data) return data.code
  return undefined
}

export function requestErrorMessage(error: unknown, fallback: string) {
  switch (requestErrorCode(error)) {
    case "no-collection":
      return "Choose a shelf for requested books first."
    case "invalid-collection":
      return "That shelf is no longer available. Choose another one."
    case "no-seeders-ebook":
      return "That ebook has no seeders now. Choose another version."
    case "no-seeders-audio":
      return "That audiobook has no seeders now. Choose another version."
    case "no-book":
      return "This book is no longer on your shelf."
    case "not-choosing":
      return "This format is already on its way."
    case "not-failed":
      return "This narration sync no longer needs a retry."
    case "adapter": {
      const { data } = error as {
        data: { reason?: unknown; retryAfter?: unknown }
      }
      if (data.reason === "source-signed-out") {
        return "The download source needs its sign-in renewed. Ask whoever runs the server to sign in again."
      }
      if (data.reason === "rate-limited" || requestErrorStatus(error) === 429) {
        const seconds = data.retryAfter
        if (typeof seconds !== "number" || !Number.isFinite(seconds)) {
          return "The download source is busy. Try again in a few minutes."
        }
        if (seconds <= 1)
          return "The download source is busy. Try again in a moment."
        const minutes = Math.ceil(seconds / 60)
        const wait =
          seconds < 60
            ? `${seconds} seconds`
            : `${minutes} minute${minutes === 1 ? "" : "s"}`
        return `The download source is busy. Try again in ${wait}.`
      }
      return "The download source is unavailable right now. Try again later."
    }
    case "no-infohash":
      return "The download source is unavailable right now. Try again later."
    default:
      return fallback
  }
}
