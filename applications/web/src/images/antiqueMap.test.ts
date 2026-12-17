import sharp from "sharp"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AntiqueMapError, createAntiqueMap } from "@/images/antiqueMap"

const provider = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.stubGlobal("fetch", provider)
})

afterEach(() => {
  vi.unstubAllGlobals()
  provider.mockReset()
})

function edit(input: Buffer, signal = new AbortController().signal) {
  return createAntiqueMap(input, "test-key", signal)
}

function generated(image: Buffer) {
  return Response.json({ data: [{ b64_json: image.toString("base64") }] })
}

function white(width = 80, height = 64) {
  return sharp({ create: { width, height, channels: 3, background: "white" } })
}

describe("antique map", () => {
  it("keeps every ink pixel in place and uses only broad color from the edit", async () => {
    const width = 160
    const height = 96
    const raw = { width, height, channels: 3 } as const
    const ink = Buffer.alloc(width * height * 3, 255)
    const art = Buffer.alloc(ink.length)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 3
        // A one-pixel capital H and a rule all the way to both edges.
        if (
          y === 80 ||
          (y >= 8 &&
            y <= 22 &&
            x >= 8 &&
            x <= 16 &&
            (x === 8 || x === 16 || y === 15))
        ) {
          ink.fill(0, i, i + 3)
        }
        // The provider invented a second letter on the blue sea.
        const bogus =
          y >= 36 &&
          y <= 50 &&
          x >= 112 &&
          x <= 120 &&
          (x === 112 || x === 120 || y === 43)
        if (!bogus) art.set(x < 80 ? [245, 210, 160] : [65, 165, 220], i)
      }
    }
    const source = await sharp(ink, { raw }).png().toBuffer()
    provider.mockResolvedValueOnce(
      generated(await sharp(art, { raw }).png().toBuffer()),
    )
    const output = await edit(source)
    expect(await sharp(output).metadata()).toMatchObject({
      format: "jpeg",
      width,
      height,
    })
    const result = await sharp(output).raw().toBuffer()
    expect(result.map((v) => (v < 85 ? 0 : 255))).toEqual(ink)
    const land = (43 * width + 32) * 3
    const sea = (43 * width + 116) * 3
    expect(result[land]! - result[land + 2]!).toBeGreaterThan(20)
    expect(result[sea + 2]! - result[sea]!).toBeGreaterThan(10)
    // Compare areas rather than individual pixels of the paper grain.
    function redMean(x: number) {
      let sum = 0
      for (let y = 36; y <= 50; y++) {
        for (let dx = 0; dx < 9; dx++) sum += result[(y * width + x + dx) * 3]!
      }
      return sum / (15 * 9)
    }
    expect(Math.abs(redMean(112) - redMean(128))).toBeLessThan(5)
  })

  it("sends one oriented, metadata-free JPEG without shrinking the final map to reference size", async () => {
    const source = await white(2000, 500)
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer()
    provider.mockResolvedValueOnce(generated(await white().webp().toBuffer()))
    const output = await edit(source)
    expect(await sharp(output).metadata()).toMatchObject({
      width: 500,
      height: 2000,
    })
    expect(provider).toHaveBeenCalledOnce()
    const [endpoint, init] = provider.mock.calls[0]!
    expect(endpoint).toBe("https://openrouter.ai/api/v1/images")
    expect(init).toMatchObject({ method: "POST", redirect: "error" })
    if (typeof init?.body !== "string") throw new Error("Missing request body")
    const request = JSON.parse(init.body) as {
      input_references: [{ image_url: { url: string } }]
    }
    expect(request.input_references).toHaveLength(1)
    const url = request.input_references[0].image_url.url
    const prefix = "data:image/jpeg;base64,"
    expect(url.startsWith(prefix)).toBe(true)
    const ref = await sharp(
      Buffer.from(url.slice(prefix.length), "base64"),
    ).metadata()
    expect(ref).toMatchObject({ width: 384, height: 1536, format: "jpeg" })
    expect(ref.exif).toBeUndefined()
  })

  it("rejects unsafe, oversized, animated and truncated inputs before spending", async () => {
    const frames = Buffer.alloc(8 * 16 * 3)
    frames.fill(255, frames.length / 2)
    const animated = await sharp(frames, {
      raw: { width: 8, height: 16, pageHeight: 8, channels: 3 },
    })
      .gif()
      .toBuffer()
    const jpg = await white().jpeg().toBuffer()
    for (const input of [
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>',
      ),
      await white(16_385, 1).png().toBuffer(),
      animated,
      jpg.subarray(0, -12),
    ]) {
      await expect(edit(input)).rejects.toMatchObject({ status: 400 })
    }
    expect(provider).not.toHaveBeenCalled()
  })

  it("does not follow URLs, retry a charge or leak provider failures", async () => {
    const source = await white().gif().toBuffer()
    for (const response of [
      new Response("private diagnostic", { status: 429 }),
      Response.json({ data: [{ url: "https://example.invalid/image" }] }),
      generated(Buffer.from("not an image")),
      new Response("private diagnostic"),
    ]) {
      provider.mockResolvedValueOnce(response)
      const error: unknown = await edit(source).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(AntiqueMapError)
      expect(error).toMatchObject({ status: 502 })
      expect(String(error)).not.toContain("private diagnostic")
      expect(provider).toHaveBeenCalledOnce()
      provider.mockClear()
    }
  })

  it("stops an oversized chunked response even without Content-Length", async () => {
    const chunk = new Uint8Array(1024 * 1024)
    const cancel = vi.fn()
    let remaining = 20
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (remaining-- > 0) controller.enqueue(chunk)
        else controller.close()
      },
      cancel,
    })
    provider.mockResolvedValueOnce(new Response(body))
    await expect(edit(await white().webp().toBuffer())).rejects.toMatchObject({
      status: 502,
    })
    expect(cancel).toHaveBeenCalledOnce()
  })

  it("honors cancellation before any paid call", async () => {
    await expect(
      edit(await white().png().toBuffer(), AbortSignal.abort()),
    ).rejects.toMatchObject({ name: "AbortError" })
    expect(provider).not.toHaveBeenCalled()
  })
})
