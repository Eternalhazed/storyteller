import assert from "node:assert/strict"
import { test } from "vitest"

import { pushUnavailableReason } from "./pushUnavailable"

test("names the common Google push failures plainly", () => {
  assert.equal(
    pushUnavailableReason(
      "Unable to get Firebase Messaging instance. Did you configure `googleServicesFile` path in app config? Default FirebaseApp is not initialized in this process",
    ),
    "This build of the app has no Google push setup.",
  )
  assert.equal(
    pushUnavailableReason("java.io.IOException: SERVICE_NOT_AVAILABLE"),
    "Google Play services isn't available on this device.",
  )
  assert.equal(
    pushUnavailableReason("Google Play services did not answer"),
    "Google Play services didn't answer.",
  )
  assert.equal(
    pushUnavailableReason("java.io.IOException: AUTHENTICATION_FAILED"),
    "Google Play services couldn't sign this device in for push.",
  )
})

test("keeps an unknown failure to its first sentence", () => {
  assert.equal(
    pushUnavailableReason("Something odd happened. Details follow here."),
    "Something odd happened.",
  )
  assert.equal(pushUnavailableReason("x".repeat(200)).length, 140)
})
