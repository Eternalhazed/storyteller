import assert from "node:assert"
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, it } from "vitest"

import { DeliveryError } from "@/assets/library/deliver"
import {
  DRM_PROTECTED,
  convertKindleBook,
  isDrmProtected,
} from "@/requests/convert"

/** The start of a MOBI file: a PalmDB header, one record, its MOBI header. */
function mobi(encryption: number): Buffer {
  const file = Buffer.alloc(86 + 16)
  file.write("Royal_Flash", 0, "latin1")
  file.write("BOOKMOBI", 60, "latin1")
  file.writeUInt16BE(1, 76)
  file.writeUInt32BE(86, 78)
  // record 0: compression, unused, text length, records, record size, encryption
  file.writeUInt16BE(2, 86)
  file.writeUInt16BE(encryption, 86 + 12)
  return file
}

const folders: string[] = []
afterEach(async () => {
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true })
  }
})

async function scratch() {
  const folder = await mkdtemp(join(tmpdir(), "kindle-"))
  folders.push(folder)
  return folder
}

describe("Kindle files", () => {
  it("are recognised as DRM-protected from their header", async () => {
    const folder = await scratch()
    const locked = join(folder, "locked.azw")
    const open = join(folder, "open.mobi")
    const text = join(folder, "notes.prc")
    await writeFile(locked, mobi(2))
    await writeFile(open, mobi(0))
    await writeFile(text, "not a Kindle book")
    assert.strictEqual(await isDrmProtected(locked), true)
    assert.strictEqual(await isDrmProtected(open), false)
    assert.strictEqual(await isDrmProtected(text), false)
  })

  it("fail with a clear message, converting nothing, when DRM-protected", async () => {
    const folder = await scratch()
    const source = join(folder, "Royal Flash.azw")
    await writeFile(source, mobi(1))
    const staging = join(folder, "staging")
    await assert.rejects(
      convertKindleBook("ebook-convert", source, staging),
      (error) =>
        error instanceof DeliveryError &&
        error.message === DRM_PROTECTED &&
        !error.retryable,
    )
    assert.deepStrictEqual(await readdir(folder), ["Royal Flash.azw"])
  })

  it("keep a finished conversion, so a retried import doesn't convert again", async () => {
    const folder = await scratch()
    const source = join(folder, "Royal Flash.mobi")
    await writeFile(source, mobi(0))
    const staging = join(folder, "staging")
    await mkdir(staging)
    await writeFile(join(staging, "Royal Flash.epub"), "converted")
    assert.strictEqual(
      await convertKindleBook(
        join(folder, "no-such-converter"),
        source,
        staging,
      ),
      join(staging, "Royal Flash.epub"),
    )
  })

  it("leave no half-written EPUB when the converter fails", async () => {
    const folder = await scratch()
    const source = join(folder, "Royal Flash.mobi")
    await writeFile(source, mobi(0))
    const staging = join(folder, "staging")
    await assert.rejects(
      convertKindleBook(join(folder, "no-such-converter"), source, staging),
      (error) =>
        error instanceof DeliveryError &&
        error.message.startsWith("Converting the Kindle file to EPUB failed") &&
        !error.retryable,
    )
    assert.deepStrictEqual(await readdir(staging), [])
  })
})
