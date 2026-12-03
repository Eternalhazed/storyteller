import { type RankedRelease } from "@storyteller/web/src/requests/ranking"
import { type ChosenWork } from "@storyteller/web/src/requests/types"
import { describe, expect, test } from "vitest"

import {
  editionGroups,
  editionLabels,
  narratorGroups,
  otherLanguage,
  showsOwnTitle,
} from "./releaseGroups"

const work: ChosenWork = {
  title: "Harry Potter and the Philosopher's Stone",
  authors: ["J. K. Rowling"],
  language: "en",
}

let next = 0
function release({
  title = work.title,
  narrators = null,
  language = null,
  excluded = null,
}: {
  title?: string
  narrators?: string[] | null
  language?: string | null
  excluded?: string | null
}): RankedRelease {
  next += 1
  return {
    source: "src",
    id: String(next),
    kind: narrators ? "audio" : "ebook",
    title,
    authors: work.authors,
    seeders: 5,
    size: 1000,
    infohash: null,
    files: null,
    facts: {
      narrators: narrators ? { value: narrators, source: "field" } : null,
      abridged: null,
      dramatized: null,
      language: language ? { value: language, source: "field" } : null,
      fileTypes: null,
      bitrateKbps: null,
      durationSeconds: null,
      pack: null,
      series: null,
      publishedYear: null,
    },
    flags: [],
    excluded,
    selection: null,
  }
}

const CAST = [
  "Adeel Akhtar",
  "Arabella Stanton",
  "Cush Jumbo",
  "Hugh Laurie",
  "Indira Varma",
]

describe("narratorGroups", () => {
  test("groups versions by narrator in ranked order, unknown narrators last", () => {
    const dale = release({ narrators: ["Jim Dale"] })
    const fry = release({ narrators: ["Stephen Fry"] })
    const unknown = release({ narrators: [] })
    const daleAgain = release({ narrators: ["Jim Dale"] })
    const groups = narratorGroups([dale, unknown, fry, daleAgain], work)
    expect(groups.map((group) => group.label)).toEqual([
      "Jim Dale",
      "Stephen Fry",
      "Narrator unknown",
    ])
    expect(groups[0]!.releases).toEqual([dale, daleAgain])
  })

  test("treats a cast listed in full and in part as one recording", () => {
    const full = release({ narrators: CAST })
    const leads = release({ narrators: CAST.slice(1, 4).reverse() })
    const pair = release({ narrators: ["Hugh Laurie", "Cush Jumbo"] })
    const groups = narratorGroups([full, leads, pair], work)
    expect(groups).toHaveLength(2)
    expect(groups[0]!.releases).toEqual([full, leads])
    expect(groups[0]!.label).toBe("Adeel Akhtar, Arabella Stanton and 3 others")
    expect(groups[0]!.fullNames).toBe(CAST.join(", "))
    expect(groups[1]!.label).toBe("Hugh Laurie & Cush Jumbo")
  })

  test("matches names regardless of order, punctuation and accents", () => {
    const one = release({ narrators: ["Michael D. C. Drout", "Zoë Wanamaker"] })
    const two = release({ narrators: ["Zoe Wanamaker", "Michael D C Drout"] })
    expect(narratorGroups([one, two], work)).toHaveLength(1)
  })

  test("keeps another language's recording apart and names the language", () => {
    const english = release({ narrators: ["Jim Dale"], language: "en-US" })
    const german = release({ narrators: ["Jim Dale"], language: "de" })
    const groups = narratorGroups([german, english], work)
    expect(groups.map(({ label, language }) => [label, language])).toEqual([
      ["Jim Dale", "German"],
      ["Jim Dale", null],
    ])
  })

  test("puts groups that cannot be chosen after every usable group", () => {
    const blocked = release({
      narrators: ["Jim Dale"],
      excluded: "Different title",
    })
    const unknown = release({ narrators: null })
    const groups = narratorGroups([blocked, unknown], work)
    expect(groups.map((group) => group.label)).toEqual([
      "Narrator unknown",
      "Jim Dale",
    ])
  })
})

describe("editions", () => {
  test("reads edition words from titles", () => {
    expect(
      editionLabels(
        "The Lion, the Witch and the Wardrobe: Full Color Collector's Edition",
      ),
    ).toEqual(["Collector's edition", "Full colour"])
    expect(editionLabels("The Stand: The Complete and Uncut Edition")).toEqual([
      "Uncut",
    ])
    expect(editionLabels("Dune (Unabridged)")).toEqual([])
    expect(editionLabels("Dune (Abridged)")).toEqual(["Abridged"])
    expect(editionLabels("The Hobbit: 75th Anniversary Edition")).toEqual([
      "Anniversary edition",
    ])
    expect(editionLabels("Harry Potter and the Philosopher's Stone")).toEqual(
      [],
    )
  })

  test("groups ebook versions by edition and language", () => {
    const plain = release({ title: work.title })
    const illustrated = release({
      title: `${work.title} (Illustrated Edition)`,
    })
    const plainAgain = release({ title: work.title })
    const german = release({ title: work.title, language: "de" })
    const groups = editionGroups([illustrated, plain, german, plainAgain], work)
    expect(
      groups.map(({ label, language, releases }) => [
        label,
        language,
        releases.length,
      ]),
    ).toEqual([
      ["Illustrated", null, 1],
      ["No edition named", null, 2],
      ["No edition named", "German", 1],
    ])
  })
})

describe("labels", () => {
  test("names a language only when it isn't the one wanted", () => {
    expect(
      otherLanguage(release({ language: "en" }), {
        ...work,
        language: "en-GB",
      }),
    ).toBeNull()
    expect(
      otherLanguage(release({ language: "hu" }), { ...work, language: null }),
    ).toBe("Hungarian")
    expect(otherLanguage(release({ language: "eo" }), work)).toBe("EO")
    expect(otherLanguage(release({}), work)).toBeNull()
  })

  test("shows a version's title only when it isn't the book's title", () => {
    expect(
      showsOwnTitle(
        release({ title: "HARRY POTTER and the Philosopher’s Stone" }),
        work,
      ),
    ).toBe(false)
    expect(
      showsOwnTitle(
        release({ title: "Harry Potter and the Sorcerer's Stone" }),
        work,
      ),
    ).toBe(true)
  })
})
