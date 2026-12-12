import { expect, test } from "vitest"

import { buildTimeline, playbackWindow, seekTarget } from "./audioTimeline"

const tracks = [
  { relativeUri: "a.m4b", title: "A", duration: 120 },
  { relativeUri: "b.m4b", title: "B", duration: 90 },
]

test("a chapter extends into the next file until the next real chapter marker", () => {
  const timeline = buildTimeline(tracks, [
    {
      href: "a.m4b",
      title: "Part 1",
      children: [{ href: "a.m4b#t=65.25", title: "The crossing" }],
    },
    { href: "b.m4b#t=25,80", title: "Arrival" },
  ])
  expect(playbackWindow(timeline, 1, 3)).toMatchObject({
    title: "The crossing",
    elapsed: 57.75,
    duration: 79.75,
    absolute: 123,
  })
  expect(playbackWindow(timeline, 1, 25)).toMatchObject({
    title: "Arrival",
    elapsed: 0,
    duration: 65,
  })
  expect(seekTarget(timeline, 120)).toEqual({
    relativeUri: "b.m4b",
    position: 0,
  })
  expect(seekTarget(timeline, 145)).toEqual({
    relativeUri: "b.m4b",
    position: 25,
  })
  expect(seekTarget(timeline, 1000)).toEqual({
    relativeUri: "b.m4b",
    position: 90,
  })
})

test("missing and malformed contents fall back to actual tracks and never seek to unknown files", () => {
  const timeline = buildTimeline(tracks, [
    { href: "missing" },
    { href: "b.m4b#t=oops" },
    { href: "a.m4b#t=999" },
  ])
  expect(playbackWindow(timeline, 1, 8)).toMatchObject({
    label: "Track 2 of 2",
    title: "B",
    elapsed: 8,
    duration: 90,
  })
  expect(seekTarget(timeline, NaN)).toBeNull()
  expect(seekTarget(buildTimeline([]), 40)).toBeNull()
})

test("one file with nested duplicate starts, introductory material and out-of-order links", () => {
  const timeline = buildTimeline(tracks.slice(0, 1), [
    { href: "a.m4b#t=85" },
    {
      href: "a.m4b#t=10",
      title: "Part",
      children: [{ href: "a.m4b#t=10", title: "First" }],
    },
  ])
  expect(playbackWindow(timeline, 0, 2)).toMatchObject({
    title: "Opening",
    duration: 10,
  })
  expect(playbackWindow(timeline, 0, 10)).toMatchObject({
    title: "First",
    duration: 75,
  })
})
