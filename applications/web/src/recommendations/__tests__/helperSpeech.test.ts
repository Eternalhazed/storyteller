import { setTimeout as wait } from "node:timers/promises"

import { type Mock, afterEach, describe, expect, it, vi } from "vitest"

import {
  FALLBACK_SPEECH_MODEL,
  readSpeechUpload,
  transcribeSpeech,
} from "@/recommendations/helperSpeech"

vi.mock("node:timers/promises", () => ({
  setTimeout: vi.fn().mockResolvedValue(undefined),
}))

const config = { apiKey: "test-key", model: "microsoft/mai-transcribe-2.5" }
const wav = Buffer.from("wave data")

function transcribe(signal = new AbortController().signal) {
  return transcribeSpeech(config, wav, "en", signal)
}

function delays() {
  return vi.mocked(wait).mock.calls.map(([ms]) => ms)
}

/** The model each provider call asked for. */
function models(fetch: Mock<typeof globalThis.fetch>) {
  return fetch.mock.calls.map(([, init]) => {
    if (typeof init?.body !== "string") return null
    const body: unknown = JSON.parse(init.body)
    return body && typeof body === "object" && "model" in body
      ? body.model
      : null
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe("dictation provider retry policy", () => {
  it("retries transport failures, rate limits, and missing text on the last model before returning text", async () => {
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("no response"))
      .mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { "Retry-After": "0.7" } }),
      )
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({ text: "  A new series  " }))
    vi.stubGlobal("fetch", fetch)
    await expect(
      transcribeSpeech(
        { ...config, model: FALLBACK_SPEECH_MODEL },
        wav,
        "en",
        new AbortController().signal,
      ),
    ).resolves.toBe("A new series")
    expect(delays()).toEqual([300, 700, 900])
    expect(fetch).toHaveBeenLastCalledWith(
      "https://openrouter.ai/api/v1/audio/transcriptions",
      expect.objectContaining({
        method: "POST",
        headers: {
          Authorization: "Bearer test-key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: FALLBACK_SPEECH_MODEL,
          input_audio: { data: wav.toString("base64"), format: "wav" },
          language: "en",
        }),
      }),
    )
  })

  it("returns an empty transcript (no speech heard) without retrying", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ text: "  " }))
    vi.stubGlobal("fetch", fetch)
    await expect(transcribe()).resolves.toBe("")
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it("hands over after a short wait, then gives the last model three retries on 5xx", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 503 }))
    vi.stubGlobal("fetch", fetch)
    await expect(transcribe()).rejects.toMatchObject({ status: 502 })
    expect(models(fetch)).toEqual([
      ...Array<string>(3).fill(config.model),
      ...Array<string>(4).fill(FALLBACK_SPEECH_MODEL),
    ])
    // The first model's 1 s budget allows 300 + 600 ms; the last model's 2 s
    // allows the full 300 + 600 + 900 ms.
    expect(delays()).toEqual([300, 600, 300, 600, 900])
  })

  it("moves to the fallback model while the configured one stays rate limited", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { "Retry-After": "2" } }),
      )
      .mockResolvedValueOnce(Response.json({ text: "A new series" }))
    vi.stubGlobal("fetch", fetch)
    await expect(transcribe()).resolves.toBe("A new series")
    expect(models(fetch)).toEqual([config.model, FALLBACK_SPEECH_MODEL])
    // Retry-After 2 s is past the first model's budget: no wait before moving on.
    expect(delays()).toEqual([])
  })

  it("moves to the fallback model when the configured one rejects the request", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ text: "busy" }))
    vi.stubGlobal("fetch", fetch)
    // A transcript that reads like a status word is still the transcript.
    await expect(transcribe()).resolves.toBe("busy")
    expect(models(fetch)).toEqual([config.model, FALLBACK_SPEECH_MODEL])
  })

  it("does not try the fallback twice when it is the configured model", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 503 }))
    vi.stubGlobal("fetch", fetch)
    await expect(
      transcribeSpeech(
        { ...config, model: FALLBACK_SPEECH_MODEL },
        wav,
        null,
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ status: 502 })
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it("reports a rejection by every model without exposing the response body", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(
        new Response("private upstream diagnostic", { status: 401 }),
      )
    vi.stubGlobal("fetch", fetch)
    const error: unknown = await transcribe().catch((cause: unknown) => cause)
    expect(error).toMatchObject({ status: 502 })
    expect(String(error)).toContain("Check the server's dictation settings")
    expect(String(error)).not.toContain("private upstream diagnostic")
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(delays()).toEqual([])
  })

  it("honors cancellation before retrying a transport error", async () => {
    const controller = new AbortController()
    const fetch = vi.fn(() => {
      controller.abort()
      return Promise.reject(new TypeError("no response"))
    })
    vi.stubGlobal("fetch", fetch)
    await expect(transcribe(controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    })
    expect(fetch).toHaveBeenCalledOnce()
    expect(delays()).toEqual([])
  })
})

describe("dictation upload", () => {
  it("reads a multipart audio and optional language", async () => {
    const body = new FormData()
    body.append(
      "audio",
      new File(["recording"], "voice.m4a", { type: "audio/mp4" }),
    )
    body.append("language", "en-US")
    const request = new Request("http://localhost", { method: "POST", body })
    const { audio, language } = await readSpeechUpload(
      request,
      new AbortController().signal,
    )
    expect(language).toBe("en-US")
    expect(await audio.text()).toBe("recording")
  })

  it("rejects an oversized body without relying on Content-Length", async () => {
    const body = new FormData()
    body.append(
      "audio",
      new Blob([new Uint8Array(9 * 1024 * 1024)]),
      "voice.m4a",
    )
    const request = new Request("http://localhost", { method: "POST", body })
    await expect(
      readSpeechUpload(request, new AbortController().signal),
    ).rejects.toMatchObject({ status: 413 })
  })
})
