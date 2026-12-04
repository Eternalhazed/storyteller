const REASONS: [RegExp, string][] = [
  [/did not answer|timed? ?out/i, "Google Play services didn't answer."],
  [
    /FirebaseApp is not initialized|googleServicesFile/i,
    "This build of the app has no Google push setup.",
  ],
  [
    /AUTHENTICATION_FAILED/,
    "Google Play services couldn't sign this device in for push.",
  ],
  [
    /SERVICE_NOT_AVAILABLE|MISSING_INSTANCEID_SERVICE|Google ?Play ?services|GooglePlayServices/i,
    "Google Play services isn't available on this device.",
  ],
]

/** Why Google push failed, in a reader's words, from the error it gave. */
export function pushUnavailableReason(error: string): string {
  for (const [pattern, reason] of REASONS) {
    if (pattern.test(error)) return reason
  }
  const [first = ""] = error.split(/(?<=\.)\s/)
  return first.length > 140 ? `${first.slice(0, 139)}…` : first
}
