import assert from "node:assert/strict"
import { test } from "vitest"

import { pushDestination } from "./pushRouting"

const REQUEST = "00000000-0000-4000-8000-000000000001"
const PICK = "00000000-0000-4000-8000-000000000002"

test("preserves request taps even when the payload also has a recommendation", () => {
  const route = { pathname: "/request/[uuid]", params: { uuid: REQUEST } }
  assert.deepEqual(pushDestination({ requestUuid: REQUEST }), route)
  assert.deepEqual(
    pushDestination({ requestUuid: REQUEST, recommendationUuid: PICK }),
    route,
  )
})

test("routes recommendation taps through the notification ownership check", () => {
  const route = {
    pathname: "/recommendations/pick/[uuid]",
    params: { uuid: PICK, notification: "true" },
  }
  assert.deepEqual(pushDestination({ recommendationUuid: PICK }), route)
  assert.deepEqual(
    pushDestination({ requestUuid: {}, recommendationUuid: PICK }),
    route,
  )
})

test("opens on the server the notification names", () => {
  const SERVER = "00000000-0000-4000-8000-000000000003"
  assert.deepEqual(
    pushDestination({ requestUuid: REQUEST, serverUuid: SERVER }),
    {
      pathname: "/request/[uuid]",
      params: { uuid: REQUEST, serverUuid: SERVER },
    },
  )
  assert.deepEqual(
    pushDestination({ recommendationUuid: PICK, serverUuid: "not-an-id" }),
    {
      pathname: "/recommendations/pick/[uuid]",
      params: { uuid: PICK, notification: "true" },
    },
  )
})

test("only readable and synced request taps ask the detail page to open the book", () => {
  const serverUuid = "00000000-0000-4000-8000-000000000003"
  for (const milestone of ["readable", "synced"]) {
    assert.deepEqual(
      pushDestination({ requestUuid: REQUEST, serverUuid, milestone }),
      {
        pathname: "/request/[uuid]",
        params: { uuid: REQUEST, serverUuid, open: "true" },
      },
    )
  }
  assert.deepEqual(
    pushDestination({ requestUuid: REQUEST, milestone: "stalled" }),
    {
      pathname: "/request/[uuid]",
      params: { uuid: REQUEST },
    },
  )
})

test("ignores unknown and invalid notification payloads", () => {
  assert.equal(pushDestination(undefined), null)
  assert.equal(
    pushDestination({ requestUuid: "old", recommendationUuid: "invalid" }),
    null,
  )
})
