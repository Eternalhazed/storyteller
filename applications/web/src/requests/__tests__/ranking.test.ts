import assert from "node:assert"

import { describe, it } from "vitest"

import {
  EPUB_AVAILABLE,
  NO_CONVERTER,
  type RankingContext,
  rankReleases,
  recommendPair,
} from "@/requests/ranking"
import { type Release } from "@/requests/types"

import recorded from "./fixtures/searchResults.json"

const releases = recorded.releases as Release[]
const context: RankingContext = {
  work: recorded.work,
  editionNarrators: recorded.editionNarrators,
  canConvert: false,
}

describe("ranking recorded search results", () => {
  const audio = rankReleases(releases, "audio", context)
  const ebooks = rankReleases(releases, "ebook", context)

  it("puts the reader's narrator, unabridged, single M4B first, and drops dead releases", () => {
    assert.deepStrictEqual(
      audio.map((release) => release.id),
      [
        "a-farley-m4b",
        "a-farley-mp3",
        "a-abridged",
        "a-popular-unverified",
        "a-pack",
        "a-german",
        "a-thin",
      ],
    )
  })

  it("lists packs, thin audio and other languages, but never recommends them", () => {
    const excluded = Object.fromEntries(
      audio.map((release) => [release.id, release.excluded]),
    )
    assert.strictEqual(excluded["a-pack"], "Contains more than one book")
    assert.strictEqual(excluded["a-thin"], "Audio at 32 kbps")
    assert.strictEqual(excluded["a-german"], "In another language (de)")
    assert.strictEqual(excluded["a-farley-m4b"], null)
  })

  it("only trusts a narrator from a structured field", () => {
    const popular = audio.find(
      (release) => release.id === "a-popular-unverified",
    )
    assert.ok(popular?.flags.includes("narrator-unverified"))
  })

  it("rejects ebooks without an EPUB and flags other books", () => {
    assert.deepStrictEqual(
      ebooks.map((release) => [release.id, release.excluded, release.flags]),
      [
        ["e-epub", null, ["few-seeders"]],
        ["e-other-book", null, ["title-differs"]],
        ["e-mobi", NO_CONVERTER, ["converted"]],
      ],
    )
  })

  it("takes a Kindle file to convert only when no EPUB can be had", () => {
    const convert = { ...context, canConvert: true }
    const withEpub = rankReleases(releases, "ebook", convert)
    assert.strictEqual(
      withEpub.find((release) => release.id === "e-mobi")?.excluded,
      EPUB_AVAILABLE,
    )
    assert.strictEqual(recommendPair(withEpub, [], convert).ebook?.id, "e-epub")

    const kindleOnly = rankReleases(
      releases.filter((release) => release.id === "e-mobi"),
      "ebook",
      convert,
    )
    const pair = recommendPair(kindleOnly, [], convert)
    assert.strictEqual(pair.ebook?.id, "e-mobi")
    assert.ok(pair.reasons.includes("Ebook converted from Kindle format"))
  })

  it("recommends a pair with the reasons that decided it", () => {
    const pair = recommendPair(ebooks, audio, context)
    assert.strictEqual(pair.ebook?.id, "e-epub")
    assert.strictEqual(pair.audio?.id, "a-farley-m4b")
    assert.deepStrictEqual(pair.reasons, [
      "Same narrator as your other books in this series",
      "Unabridged",
      "One chaptered file",
      "14 people sharing",
      "Ebook: only 2 people sharing",
    ])
  })

  it("recommends nothing rather than a pack or the wrong book", () => {
    const onlyBad = rankReleases(
      releases.filter((release) =>
        ["a-pack", "e-other-book"].includes(release.id),
      ),
      "audio",
      context,
    )
    const ebookOnlyBad = rankReleases(
      releases.filter((release) => release.id === "e-other-book"),
      "ebook",
      context,
    )
    const pair = recommendPair(ebookOnlyBad, onlyBad, context)
    assert.strictEqual(pair.audio, null)
    assert.strictEqual(pair.ebook, null)
  })

  it("matches a release named by the main title of a subtitled catalog work", () => {
    const [epub] = releases.filter((release) => release.id === "e-epub")
    const rank = (releaseTitle: string, workTitle: string) =>
      rankReleases([{ ...epub!, title: releaseTitle }], "ebook", {
        ...context,
        work: { ...context.work, title: workTitle, altTitles: [] },
      })[0]?.flags.includes("title-differs")
    assert.strictEqual(rank("Moby Dick", "Moby-Dick: Annotated Edition"), false)
    assert.strictEqual(rank("Moby Dick (2003)", "Moby-Dick"), false)
    // a title inside another word is not a match
    assert.strictEqual(rank("Itinerary", "It"), true)
  })
})

describe("ranking EPUBs and Kindle files", () => {
  const author = ["George MacDonald Fraser"]
  const work = { title: "Royal Flash", authors: author }
  const convert: RankingContext = {
    work,
    editionNarrators: [],
    canConvert: true,
  }
  /** The most shared go first in the list, so only the rules can order them. */
  const ebook = (
    id: string,
    seeders: number,
    title: string,
    ...paths: string[]
  ): Release => ({
    source: "src",
    id,
    kind: "ebook",
    title,
    authors: author,
    seeders,
    size: 1,
    infohash: null,
    files: paths.map((path) => ({ path, size: 10 })),
    facts: {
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
    },
  })
  const all = [
    ebook(
      "kindle-pack",
      40,
      "Flashman Books 1-3",
      "01 Flashman.mobi",
      "02 Royal Flash.mobi",
    ),
    ebook("kindle", 30, "Royal Flash", "Royal Flash.azw3"),
    ebook(
      "epub-pack",
      20,
      "Flashman Books 1-3",
      "01 Flashman.epub",
      "02 Royal Flash.epub",
    ),
    ebook("epub", 10, "Royal Flash", "Royal Flash.epub"),
  ]

  it("puts an EPUB of its own first, then one from a pack, then Kindle files the same way", () => {
    assert.deepStrictEqual(
      rankReleases(all, "ebook", convert).map((release) => [
        release.id,
        release.excluded,
      ]),
      [
        ["epub", null],
        ["epub-pack", null],
        ["kindle", EPUB_AVAILABLE],
        ["kindle-pack", EPUB_AVAILABLE],
      ],
    )
  })

  it("ranks Kindle files the same way once there is no EPUB", () => {
    const kindle = rankReleases(
      all.filter((release) => release.id.startsWith("kindle")),
      "ebook",
      convert,
    )
    assert.deepStrictEqual(
      kindle.map((release) => [release.id, release.excluded]),
      [
        ["kindle", null],
        ["kindle-pack", null],
      ],
    )
  })
})
