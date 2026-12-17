import assert from "node:assert/strict"

import { it, vi } from "vitest"

import { decide, type DeciderQuestion } from "./client"

it("accepts mixed choice and score answers and rejects out-of-set or missing responses", async () => {
  const questions: Record<string, DeciderQuestion> = {
    format: {
      type: "choice",
      instructions: "Select a format.",
      criteria: { audio: null, text: null },
    },
    match: {
      type: "score",
      instructions: "How close a match?",
      criteria: ["none", "partial", "exact"],
    },
  }
  const answers = {
    format: {
      type: "choice",
      choice: "audio",
      probabilities: { audio: 0.9, text: 0.1 },
    },
    match: { type: "score", score: 1.7 },
  }
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ answers }))
    .mockResolvedValueOnce(
      Response.json({
        answers: { ...answers, format: { type: "choice", choice: "video" } },
      }),
    )
    .mockResolvedValueOnce(Response.json({ answers: { match: answers.match } }))
  vi.stubGlobal("fetch", request)
  const clock = vi.spyOn(Date, "now")
  let now = Date.now()
  clock.mockImplementation(() => (now += 5000))
  try {
    const run = (signal?: AbortSignal) =>
      decide("test", "sample", questions, signal)
    assert.deepEqual((await run())?.answers, answers)
    assert.equal(await run(), null)
    assert.equal(await run(), null)
    assert.equal(await run(AbortSignal.abort()), null)
    assert.equal(request.mock.calls.length, 3)
  } finally {
    clock.mockRestore()
    vi.unstubAllGlobals()
  }
})
