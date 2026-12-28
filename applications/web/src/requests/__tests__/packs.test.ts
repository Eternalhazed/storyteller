import assert from "node:assert"

import { describe, it } from "vitest"

import {
  type AcquisitionAdapter,
  AdapterError,
  type ReleaseRef,
} from "@/requests/adapter"
import { UNOPENED_PACK } from "@/requests/matching"
import { MAX_PACK_INSPECTIONS, PackFileLists } from "@/requests/packs"
import { rankReleases } from "@/requests/ranking"
import { type ChosenWork, type Release } from "@/requests/types"

const work: ChosenWork = {
  title: "Flashman",
  authors: ["George MacDonald Fraser"],
  series: { name: "The Flashman Papers", position: 1 },
}

const NO_FACTS: Release["facts"] = {
  narrators: null,
  abridged: null,
  dramatized: null,
  language: null,
  fileTypes: null,
  bitrateKbps: null,
  durationSeconds: null,
  pack: null,
  series: null,
  publishedYear: null,
}

const PACK_FILES = [
  "The Flashman Papers/01 Flashman.epub",
  "The Flashman Papers/02 Royal Flash.epub",
  "The Flashman Papers/03 Flash for Freedom.epub",
].map((path) => ({ path, size: 400_000 }))

/** A pack as search returns it: tagged as one, its files unknown. */
function pack(id: string, seeders: number, extra: Partial<Release> = {}) {
  return {
    source: "test-source",
    id,
    kind: "ebook",
    title: "The Flashman Papers, Books 1-11",
    authors: ["George MacDonald Fraser"],
    seeders,
    size: null,
    infohash: null,
    files: null,
    facts: { ...NO_FACTS, pack: { value: true, source: "field" } },
    ...extra,
  } satisfies Release
}

/** Inspect answers with the pack's file list and counts every lookup. */
function adapter(fail = new Set<string>()) {
  const inspected: string[] = []
  const fake: AcquisitionAdapter = {
    search: () => Promise.resolve([]),
    inspect(ref: ReleaseRef) {
      inspected.push(ref.id)
      if (fail.has(ref.id)) return Promise.reject(new Error("source is down"))
      return Promise.resolve({
        ...pack(ref.id, 1),
        size: 1_200_000,
        infohash: ref.id.padEnd(40, "0"),
        files: PACK_FILES,
        facts: {
          ...pack(ref.id, 1).facts,
          fileTypes: { value: ["epub"], source: "files" },
        },
      })
    },
    add: () => Promise.reject(new Error("unused")),
    status: () => Promise.resolve([]),
  }
  return { fake, inspected }
}

const context = { work, editionNarrators: [], canConvert: false }

describe("packs whose file list is unknown", () => {
  it("are opened, so the book inside is offered instead of the pack being ruled out", async () => {
    const before = rankReleases([pack("p1", 9)], "ebook", context)
    assert.strictEqual(before[0]?.excluded, "Contains more than one book")

    const { fake, inspected } = adapter()
    const releases = await new PackFileLists().open(
      [pack("p1", 9)],
      work,
      fake,
      false,
    )
    const [ranked] = rankReleases(releases, "ebook", context)
    assert.deepStrictEqual(inspected, ["p1"])
    assert.ok(ranked)
    assert.strictEqual(ranked.excluded, null)
    assert.deepStrictEqual(
      ranked.selection?.map((file) => file.path),
      ["The Flashman Papers/01 Flashman.epub"],
    )
    // the search's seeders stand; the lookup only adds files
    assert.strictEqual(ranked.seeders, 9)
    assert.strictEqual(ranked.infohash, "p1".padEnd(40, "0"))
  })

  it("are opened a few per search, most shared first", async () => {
    const { fake, inspected } = adapter()
    const packs = [1, 5, 3, 8, 2].map((seeders) => pack(`p${seeders}`, seeders))
    const releases = await new PackFileLists().open(packs, work, fake, false)
    assert.strictEqual(inspected.length, MAX_PACK_INSPECTIONS)
    assert.deepStrictEqual(inspected, ["p8", "p5", "p3"])
    assert.deepStrictEqual(
      releases.map((release) => release.files !== null),
      [false, true, true, true, false],
    )
  })

  it("are read once and remembered, so later searches cost nothing", async () => {
    const { fake, inspected } = adapter()
    const lists = new PackFileLists()
    await lists.open([pack("p1", 4)], work, fake, false)
    const [again] = await lists.open([pack("p1", 6)], work, fake, false)
    assert.deepStrictEqual(inspected, ["p1"])
    assert.ok(again)
    assert.strictEqual(again.files?.length, PACK_FILES.length)
    assert.strictEqual(again.seeders, 6)
  })

  it("share one lookup between searches made at the same time", async () => {
    const { fake, inspected } = adapter()
    const lists = new PackFileLists()
    const [first, second] = await Promise.all([
      lists.open([pack("p1", 4)], work, fake, false),
      lists.open([pack("p1", 4)], work, fake, false),
    ])
    assert.deepStrictEqual(inspected, ["p1"])
    assert.ok(first[0]?.files && second[0]?.files)
  })

  it("surfaces source-wide failures without caching a missing file list", async () => {
    const lists = new PackFileLists()
    const { fake } = adapter()
    for (const error of [
      new AdapterError("Limited", 429),
      new AdapterError("Signed out", 503, "source-signed-out"),
    ]) {
      await assert.rejects(
        lists.open(
          [pack("p1", 4)],
          work,
          {
            ...fake,
            inspect: () => Promise.reject(error),
          },
          false,
        ),
        (cause) => cause === error,
      )
    }
    const [recovered] = await lists.open([pack("p1", 4)], work, fake, false)
    assert.deepStrictEqual(recovered?.files, PACK_FILES)
  })

  it("say so when they cannot be opened, and are tried again later", async () => {
    let now = 0
    const { fake, inspected } = adapter(new Set(["p1"]))
    const lists = new PackFileLists(() => now)
    const kept = await lists.open([pack("p1", 4)], work, fake, false)
    assert.deepStrictEqual(kept, [{ ...pack("p1", 4), unopened: true }])
    assert.strictEqual(
      rankReleases(kept, "ebook", context)[0]?.excluded,
      UNOPENED_PACK,
    )
    await lists.open([pack("p1", 4)], work, fake, false)
    assert.deepStrictEqual(inspected, ["p1"])
    now += 11 * 60 * 1000
    await lists.open([pack("p1", 4)], work, fake, false)
    assert.deepStrictEqual(inspected, ["p1", "p1"])
  })

  it("are left alone when their files are known or something else rules them out", async () => {
    const { fake, inspected } = adapter()
    const releases = [
      pack("listed", 5, { files: PACK_FILES }),
      pack("german", 5, {
        facts: {
          ...NO_FACTS,
          pack: { value: true, source: "field" },
          language: { value: "de", source: "field" },
        },
      }),
      pack("single", 5, { title: "Flashman", facts: NO_FACTS }),
      pack("dead", 0),
    ]
    const opened = await new PackFileLists().open(
      releases,
      { ...work, language: "en" },
      fake,
      false,
    )
    assert.deepStrictEqual(inspected, [])
    assert.strictEqual(opened, releases)
  })
})
