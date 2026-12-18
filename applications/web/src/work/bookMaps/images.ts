// Namespace import: the production worker bundle's banner already declares `createRequire`.
import * as nodeModule from "node:module"
import { join } from "node:path"

import type * as Ort from "onnxruntime-node"
import sharp from "sharp"

const TILE = 224
const BORDER = 8
const STEP = TILE - 2 * BORDER
const OUTPUT = TILE * 3
const MAX_PIXELS = 8_000_000
const EDGE = 4096

export type Bounds = { width: number; height: number; format: string }

function fits(w: number, h: number) {
  return w <= EDGE && h <= EDGE && w * h <= MAX_PIXELS
}

export async function probe(data: Uint8Array): Promise<Bounds | null> {
  if (data[0] === 66 && data[1] === 77 && data.length >= 54) {
    const header = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
    return {
      width: header.readInt32LE(18),
      height: Math.abs(header.readInt32LE(22)),
      format: "bmp",
    }
  }
  const info = await sharp(data, { limitInputPixels: 32768 ** 2 })
    .metadata()
    .catch(() => null)
  if (!info || info.format === "svg") return null
  return { width: info.width, height: info.height, format: info.format }
}

// The prebuilt libvips omits BMP. Decode uncompressed Windows DIB rows (BGR or palette).
export async function rasterBytes(data: Uint8Array, bounds: Bounds) {
  if (bounds.format !== "bmp") return data
  const { width, height } = bounds
  const bmp = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  const offset = bmp.readUInt32LE(10)
  const palette = 14 + bmp.readUInt32LE(14)
  const bits = bmp.readUInt16LE(28)
  const stride = Math.ceil((width * bits) / 32) * 4
  if (
    palette < 54 ||
    offset < palette ||
    offset + stride * height > bmp.length ||
    bmp.readUInt32LE(30) !== 0 ||
    ![1, 4, 8, 24, 32].includes(bits)
  )
    throw new Error("Invalid or unsupported BMP")
  const rgb = Buffer.allocUnsafe(width * height * 3)
  const bottomUp = bmp.readInt32LE(22) > 0
  let out = 0
  for (let y = 0; y < height; y++) {
    const start = offset + (bottomUp ? height - 1 - y : y) * stride
    for (let x = 0; x < width; x++) {
      let at = start + ((x * bits) >> 3)
      if (bits <= 8) {
        const index =
          (bmp.readUInt8(at) >> (8 - bits - ((x * bits) % 8))) &
          ((1 << bits) - 1)
        at = palette + index * 4
        if (at + 4 > offset) throw new Error("Invalid BMP palette")
      }
      rgb[out++] = bmp.readUInt8(at + 2)
      rgb[out++] = bmp.readUInt8(at + 1)
      rgb[out++] = bmp.readUInt8(at)
    }
  }
  return sharp(rgb, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer()
}

export async function originalImage(
  image: Uint8Array,
  { width, height, format }: Bounds,
) {
  if (fits(width, height) && ["jpeg", "png", "gif", "webp"].includes(format)) {
    return {
      width,
      height,
      bytes: image,
      extension: format === "jpeg" ? "jpg" : format,
    }
  }
  const ratio = Math.min(
    1,
    EDGE / Math.max(width, height),
    Math.sqrt(MAX_PIXELS / (width * height)),
  )
  const { data, info } = await sharp(image, { limitInputPixels: 32768 ** 2 })
    .resize(Math.floor(width * ratio), Math.floor(height * ratio), {
      fit: "fill",
    })
    .png()
    .toBuffer({ resolveWithObject: true })
  return {
    width: info.width,
    height: info.height,
    bytes: data,
    extension: "png",
  }
}

function luminance(data: Buffer, at: number) {
  return (
    (77 * data.readUInt8(at) +
      150 * data.readUInt8(at + 1) +
      29 * data.readUInt8(at + 2) +
      128) >>
    8
  )
}

let resolution: Ort.InferenceSession | undefined

export async function enhanceMap(image: Uint8Array) {
  const {
    data: source,
    info: { width: w, height: h },
  } = await sharp(image)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const raw = { width: w, height: h, channels: 4 as const }
  const scale = fits(w * 3, h * 3) ? 3 : fits(w * 2, h * 2) ? 2 : 1
  const width = w * scale
  const height = h * scale
  let enhanced: Buffer
  if (scale === 1) {
    enhanced = source
    for (let i = 0; i < source.length; i++) {
      if (i % 4 !== 3)
        enhanced[i] = Math.max(
          0,
          Math.min(255, Math.round(1.12 * source.readUInt8(i) - 18)),
        )
    }
  } else {
    // sharp exposes libvips' linear kernel at runtime but omits it from KernelEnum.
    enhanced = await sharp(source, { raw })
      .resize(width, height, { kernel: "linear" as keyof sharp.KernelEnum })
      .raw()
      .toBuffer()
    // A missing native binding must not prevent this worker from serving other tasks or originals.
    const { InferenceSession, Tensor } = nodeModule.createRequire(
      import.meta.url,
    )("onnxruntime-node") as typeof Ort
    const session = (resolution ??= await InferenceSession.create(
      join(process.cwd(), "models", "book-maps", "super-resolution-10.onnx"),
      {
        executionProviders: ["cpu"],
        intraOpNumThreads: 2,
        interOpNumThreads: 1,
      },
    ))
    const input = new Float32Array(TILE * TILE)
    const output = new Float32Array(OUTPUT * OUTPUT)
    const feeds = { input: new Tensor("float32", input, [1, 1, TILE, TILE]) }
    const fetches = {
      output: new Tensor("float32", output, [1, 1, OUTPUT, OUTPUT]),
    }
    for (let y = 0; y < h; y += STEP) {
      for (let x = 0; x < w; x += STEP) {
        for (let j = 0; j < TILE; j++) {
          const row = Math.max(0, Math.min(h - 1, y + j - BORDER)) * w
          for (let i = 0; i < TILE; i++) {
            const col = Math.max(0, Math.min(w - 1, x + i - BORDER))
            input[j * TILE + i] = luminance(source, (row + col) * 4) / 255
          }
        }
        await session.run(feeds, fetches)
        // Discard the receptive-field border; change only brightness, not chroma or alpha.
        const count = Math.min(STEP, w - x) * scale
        for (let j = 0; j < Math.min(STEP, h - y) * scale; j++) {
          const offset =
            (BORDER * 3 + Math.floor((j * 3) / scale)) * OUTPUT + BORDER * 3
          let at = ((y * scale + j) * width + x * scale) * 4
          for (let i = 0; i < count; i++, at += 4) {
            const value = output[offset + Math.floor((i * 3) / scale)] as number
            const delta =
              Math.trunc(value * 255 + 0.5) - luminance(enhanced, at)
            for (let c = 0; c < 3; c++)
              enhanced[at + c] = Math.max(
                0,
                Math.min(255, enhanced.readUInt8(at + c) + delta),
              )
          }
        }
      }
    }
  }
  return sharp(enhanced, { raw: { width, height, channels: 4 } })
    .flatten({ background: "white" })
    .jpeg({ quality: 92 })
    .toBuffer()
}
