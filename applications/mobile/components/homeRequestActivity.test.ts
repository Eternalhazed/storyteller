import type { RequestView } from "@storyteller/web/src/requests/http"
import type { ReaderSync } from "@storyteller/web/src/syncs"
import { expect, test } from "vitest"

import type { BookWithRelations } from "@/database/books"
import type { Server } from "@/database/servers"
import { groupBookActivity } from "./readingActivity"
import type { UUID } from "@/uuid"

import {
  getHomeRequestActivity,
  hasActiveHomeActivity,
  homeHideTargets,
  isHiddenFromHome,
  mergeHomeRequestActivity,
} from "./homeRequestActivity"

const request = {
  uuid: "00000000-0000-0000-0000-000000000001",
  bookUuid: "00000000-0000-0000-0000-000000000002",
  kind: "title",
  work: { title: "A book", authors: [] as string[] },
  ebook: { status: "downloading", progress: 0.42, release: null, error: null },
  audio: { status: "none", progress: 0, release: null, error: null },
  sync: {
    status: "none",
    progress: 0,
    stage: null,
    overall: 0,
    stageLabel: null,
    etaSeconds: null,
  },
  complete: false,
  createdAt: "2026-01-01T00:00:00Z",
  closedAt: null,
  hiddenFromHome: false,
} satisfies RequestView

const sync = {
  title: "Another book",
  bookUuid: "00000000-0000-0000-0000-000000000003",
  coverPath: null,
  status: "syncing",
  overall: 0.62,
  etaSeconds: 2_400,
  stageLabel: "Transcribing",
  error: null,
  jobUuid: "00000000-0000-0000-0000-000000000004",
  hiddenFromHome: false,
} satisfies ReaderSync

test("Activity keeps hidden requests, prioritizes device failures and never combines readers", () => {
  const server = { uuid: "server", username: "one" } as unknown as Server
  const device = {
    uuid: request.bookUuid,
    serverUuid: server.uuid,
    readerUsername: "one",
    ebook: { downloadStatus: "ERROR", downloadProgress: 0 },
  } as unknown as BookWithRelations
  const rows = groupBookActivity(
    [
      { server, request: { ...request, hiddenFromHome: true } },
      {
        server: { ...server, username: "two" },
        request: {
          ...request,
          complete: true,
          ebook: { ...request.ebook, status: "ready" },
        },
      },
    ],
    [device],
    null,
  )
  expect(
    rows.map(({ section, transfers }) => [
      section,
      transfers.map(({ state }) => state.action),
    ]),
  ).toEqual([
    ["Needs attention", ["retry"]],
    ["Ready", []],
  ])
  expect(rows[0]?.remote[0]).toMatchObject({
    request: { hiddenFromHome: true },
  })
})

test("an empty feed has no strip, and an unavailable sync feed does not hide requests", () => {
  expect(getHomeRequestActivity([])).toBeNull()
  const items = mergeHomeRequestActivity("first server", [request])
  expect(getHomeRequestActivity(items)).toEqual({
    summary: "A book Downloading ebook 42%",
    heading: "A book",
    covers: items,
    label: "Downloading ebook 42%",
    percent: 42,
    action: null,
  })
})

test("standalone narration sync is shown even without book requests", () => {
  const items = mergeHomeRequestActivity("first server", undefined, [sync])
  const label = "Syncing narration 62% · Transcribing · about 40 min left"
  expect(getHomeRequestActivity(items)).toEqual({
    heading: "Another book",
    summary: `Another book ${label}`,
    covers: items,
    label,
    percent: 62,
    action: null,
  })
})

test("the strip counts both sources and shows at most three covers in order", () => {
  const lead: RequestView = {
    ...request,
    sync: {
      status: "syncing",
      progress: 0.35,
      stage: "TRANSCRIBE_CHAPTERS",
      overall: 0.62,
      stageLabel: "Transcribing",
      etaSeconds: 2_400,
    },
  }
  const items = [
    ...mergeHomeRequestActivity("first server", [lead], [sync]),
    ...mergeHomeRequestActivity("second server", [request], [sync]),
  ]
  const label = "Syncing narration 62% · Transcribing · about 40 min left"
  expect(getHomeRequestActivity(items)).toEqual({
    heading: "4 in progress · A book",
    summary: `4 in progress · A book ${label}`,
    covers: items.slice(0, 3),
    label,
    percent: 62,
    action: null,
  })
})

test("the activity strip offers a ready book without changing its status", () => {
  const ready = {
    ...request,
    ebook: { ...request.ebook, status: "ready" },
    complete: true,
  } satisfies RequestView
  expect(
    getHomeRequestActivity(mergeHomeRequestActivity("first server", [ready])),
  ).toMatchObject({
    label: "Ready to read",
    action: { label: "Read ebook now", dismissOnOpen: true },
  })
})

test("prefers open requests to overlapping syncs from the same server only", () => {
  const overlapping = { ...sync, bookUuid: request.bookUuid }
  expect(
    mergeHomeRequestActivity("first server", [request], [overlapping, sync]),
  ).toEqual([
    { server: "first server", request },
    { server: "first server", sync },
  ])
  expect(mergeHomeRequestActivity("second server", [], [overlapping])).toEqual([
    { server: "second server", sync: overlapping },
  ])
})

test("only downloads, imports, and queued/running narration sync keep Home polling", () => {
  const ready = {
    ...request,
    ebook: { ...request.ebook, status: "ready" },
  } satisfies RequestView
  expect(hasActiveHomeActivity()).toBe(false)
  expect(hasActiveHomeActivity([ready], [{ ...sync, status: "paused" }])).toBe(
    false,
  )
  expect(hasActiveHomeActivity([ready], [{ ...sync, status: "failed" }])).toBe(
    false,
  )
  expect(hasActiveHomeActivity([request])).toBe(true)
  expect(
    hasActiveHomeActivity([
      { ...ready, audio: { ...ready.audio, status: "importing" } },
    ]),
  ).toBe(true)
  for (const status of ["queued", "syncing"] as const) {
    expect(
      hasActiveHomeActivity([{ ...ready, sync: { ...ready.sync, status } }]),
    ).toBe(true)
    expect(hasActiveHomeActivity(undefined, [{ ...sync, status }])).toBe(true)
  }
})

test("a swipe hides each server's requests and the sync jobs it showed", () => {
  const first: { uuid: UUID } = { uuid: "00000000-0000-0000-0000-00000000000a" }
  const second: { uuid: UUID } = {
    uuid: "00000000-0000-0000-0000-00000000000b",
  }
  const items = [
    ...mergeHomeRequestActivity(first, [request], [sync]),
    ...mergeHomeRequestActivity(second, undefined, [
      { ...sync, jobUuid: null },
    ]),
  ]
  expect(homeHideTargets(items)).toEqual([
    {
      server: first,
      requests: [request.uuid],
      syncs: [{ bookUuid: sync.bookUuid, jobUuid: sync.jobUuid }],
    },
    {
      server: second,
      requests: [],
      syncs: [{ bookUuid: sync.bookUuid, jobUuid: null }],
    },
  ])
})

test("Home leaves out what the reader hid, whatever kind it is", () => {
  expect(isHiddenFromHome({ request })).toBe(false)
  expect(
    isHiddenFromHome({ request: { ...request, hiddenFromHome: true } }),
  ).toBe(true)
  expect(isHiddenFromHome({ sync: { ...sync, hiddenFromHome: true } })).toBe(
    true,
  )
})
