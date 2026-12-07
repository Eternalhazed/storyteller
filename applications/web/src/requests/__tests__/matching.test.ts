import assert from "node:assert"

import { describe, it } from "vitest"

import { annotateRelease } from "@/requests/ranking"
import { type ChosenWork, type Release } from "@/requests/types"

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

function release(
  title: string,
  authors: string[],
  extra: Partial<Release> = {},
): Release {
  return {
    source: "src",
    id: title,
    kind: "ebook",
    title,
    authors,
    seeders: 10,
    size: 1,
    infohash: null,
    files: null,
    facts: NO_FACTS,
    ...extra,
  }
}

const files = (...paths: string[]) => paths.map((path) => ({ path, size: 10 }))

function judge(work: ChosenWork, candidate: Release) {
  const { flags, excluded, selection } = annotateRelease(candidate, work, true)
  return {
    flags: flags.filter((flag) => flag !== "narrator-unverified"),
    excluded,
    selection: selection?.map((file) => file.path) ?? null,
  }
}

describe("which release is the requested book", () => {
  it("does not take another book that shares the series name before a colon", () => {
    const dune = {
      title: "Dune",
      authors: ["Frank Herbert"],
      series: { name: "Dune", position: 1 },
    }
    assert.deepStrictEqual(
      judge(
        dune,
        release("Dune: The Butlerian Jihad", [
          "Brian Herbert",
          "Kevin J Anderson",
        ]),
      ).flags,
      ["title-differs", "author-differs"],
    )
    const reach = { title: "Halo: The Fall of Reach", authors: ["Eric Nylund"] }
    assert.deepStrictEqual(
      judge(reach, release("Halo: First Strike", ["Eric Nylund"])).flags,
      ["title-differs"],
    )
    assert.deepStrictEqual(
      judge(reach, release("The Fall of Reach", ["Eric S Nylund"])).flags,
      [],
    )
    const rising = { title: "Red Rising", authors: ["Pierce Brown"] }
    assert.deepStrictEqual(
      judge(
        rising,
        release("Red Rising: Sons of Ares Volume 1", ["Pierce Brown"]),
      ).flags,
      ["title-differs"],
    )
    const gates = { title: "Gates of Fire", authors: ["Steven Pressfield"] }
    assert.deepStrictEqual(
      judge(
        gates,
        release("Gates of Fire: An Epic Novel of the Battle of Thermopylae", [
          "Steven Pressfield",
        ]),
      ).flags,
      [],
    )
  })

  const dune: ChosenWork = { title: "Dune", authors: ["Frank Herbert"] }

  it("takes the book itself, not a sequel or companion that contains its title", () => {
    for (const title of [
      "Dune",
      "Dune (Dune Chronicles #1)",
      "Frank Herbert - Dune",
    ]) {
      assert.deepStrictEqual(
        judge(dune, release(title, ["Frank Herbert"])).flags,
        [],
        title,
      )
    }
    for (const title of [
      "Dune Messiah",
      "The Illustrated Dune",
      "Children of Dune",
    ]) {
      assert.deepStrictEqual(
        judge(dune, release(title, ["Frank Herbert"])).flags,
        ["title-differs"],
        title,
      )
    }
  })

  it("matches a long subtitle, an aka title and initials written either way", () => {
    const babel = { title: "Babel", authors: ["R. F. Kuang"] }
    const long = release(
      "Babel: Or the Necessity of Violence: An Arcane History of the Oxford Translators' Revolution",
      ["R F Kuang"],
    )
    assert.deepStrictEqual(judge(babel, long).flags, [])
    const quarters = { title: "Beat to Quarters", authors: ["C. S. Forester"] }
    assert.deepStrictEqual(
      judge(
        quarters,
        release("The Happy Return aka Beat to Quarters", ["C S Forester"]),
      ).flags,
      [],
    )
  })

  it("flags another author's book of the same name", () => {
    const gates = { title: "Gates of Fire", authors: ["Steven Pressfield"] }
    assert.deepStrictEqual(
      judge(gates, release("Gates of Fire", ["Someone Else"])).flags,
      ["author-differs"],
    )
  })

  it("takes a release titled with its own series and place in it", () => {
    const expanse = { name: "The Expanse", position: 1 }
    for (const [title, name, series] of [
      ["Leviathan Wakes", "Leviathan Wakes: The Expanse, Book 1", expanse],
      ["Dune", "Dune: Dune Chronicles, Book 1", { name: "Dune", position: 1 }],
      [
        "Red Rising",
        "Red Rising: Red Rising Series, Book 1",
        { name: "Red Rising Saga", position: 1 },
      ],
    ] as const) {
      assert.deepStrictEqual(
        judge(
          { title, authors: ["A Writer"], series },
          release(name, ["A Writer"]),
        ).flags,
        [],
        name,
      )
    }
  })

  it('takes a series place written as "Book 1 of 9" for the whole book', () => {
    const wakes = {
      title: "Leviathan Wakes",
      authors: ["James S. A. Corey"],
      series: { name: "The Expanse", position: 1 },
    }
    assert.strictEqual(
      judge(wakes, release("Leviathan Wakes, Book 1 of 9", ["James S A Corey"]))
        .excluded,
      null,
    )
  })

  it("takes a one-volume edition of the very work, though the source calls it a set", () => {
    const lotr = release("The Lord of the Rings", ["J R R Tolkien"], {
      facts: { ...NO_FACTS, pack: { value: true, source: "field" } },
    })
    assert.deepStrictEqual(
      judge(
        { title: "The Lord of the Rings", authors: ["J. R. R. Tolkien"] },
        lotr,
      ),
      { flags: [], excluded: null, selection: null },
    )
  })

  it("never offers half a book", () => {
    const station = { title: "Downbelow Station", authors: ["C. J. Cherryh"] }
    const kings = { title: "The Way of Kings", authors: ["Brandon Sanderson"] }
    for (const [work, title] of [
      [station, "Downbelow Station (1 of 2)"],
      [kings, "The Way of Kings 2of5"],
      [kings, "The Way of Kings 3 of 5"],
    ] as const) {
      assert.strictEqual(
        judge(work, release(title, work.authors)).excluded,
        "Only part of the book",
        title,
      )
    }
  })
})

describe("one book out of a collection", () => {
  const forester = ["C S Forester"]
  const young = release("The Young Hornblower Omnibus", forester, {
    files: files(
      "The Young Hornblower Omnibus/mr_midshipman_hornblower_hornblower_saga_.epub",
      "The Young Hornblower Omnibus/hornblower_and_the_hotspur.epub",
      "The Young Hornblower Omnibus/lieutenant_hornblower.epub",
    ),
  })
  const work = (title: string) => ({ title, authors: ["C. S. Forester"] })

  it("picks the requested book's file, however the file is named", () => {
    assert.deepStrictEqual(judge(work("Mr. Midshipman Hornblower"), young), {
      flags: ["from-collection"],
      excluded: null,
      selection: [
        "The Young Hornblower Omnibus/mr_midshipman_hornblower_hornblower_saga_.epub",
      ],
    })
    assert.deepStrictEqual(
      judge(work("Hornblower and the Hotspur"), young).selection,
      ["The Young Hornblower Omnibus/hornblower_and_the_hotspur.epub"],
    )
    const series = release("Hornblower Series", forester, {
      facts: { ...NO_FACTS, pack: { value: true, source: "field" } },
      files: files(
        "C S Forester - Hornblower Series/01 Mr Midshipman Hornblower - C. S. Forester.epub",
        "C S Forester - Hornblower Series/07 A Ship of the Line - C. S. Forester.epub",
        "C S Forester - Hornblower Series/09 The Commodore - C. S. Forester.epub",
      ),
    })
    assert.deepStrictEqual(judge(work("Ship of the Line"), series).selection, [
      "C S Forester - Hornblower Series/07 A Ship of the Line - C. S. Forester.epub",
    ])
    assert.deepStrictEqual(
      judge(
        { ...work("Commodore Hornblower"), altTitles: ["The Commodore"] },
        series,
      ).selection,
      [
        "C S Forester - Hornblower Series/09 The Commodore - C. S. Forester.epub",
      ],
    )
  })

  it("says why a collection cannot give the book", () => {
    assert.deepStrictEqual(judge(work("Flying Colours"), young), {
      flags: ["pack"],
      excluded: "This book is not in the collection",
      selection: null,
    })
    const oneFile = release("The Young Hornblower Omnibus", forester, {
      files: files(
        "Omnibus/The Young Hornblower Omnibus - C. S. Forester.epub",
      ),
    })
    assert.strictEqual(
      judge(work("Lieutenant Hornblower"), oneFile).excluded,
      "All the books are in one file",
    )
    const sequels = release(
      "Frank Herbert Collection Box Set",
      ["Frank Herbert"],
      {
        files: files(
          "FH/Dune Messiah.epub",
          "FH/The Dosadi Experiment.epub",
          "FH/Gates of Fire Companion.epub",
        ),
      },
    )
    for (const title of ["Dune", "Gates of Fire"]) {
      assert.strictEqual(
        judge({ title, authors: ["Frank Herbert"] }, sequels).excluded,
        "This book is not in the collection",
        title,
      )
    }
    const twice = release("Dune Box Set", ["Frank Herbert"], {
      files: files("Dune/Dune.epub", "Other/Dune.epub"),
    })
    assert.strictEqual(
      judge(
        { title: "Dune", authors: ["Frank Herbert"] },
        {
          ...twice,
          files: files("A/Dune.epub", "B/Dune Messiah.epub", "C/Dune.epub"),
        },
      ).selection?.length,
      1,
      "the same book twice is still that book",
    )
  })

  it("prefers the exact book over a sequel, or over the first book of its series", () => {
    const set = release("Dune Box Set", ["Frank Herbert"], {
      files: files(
        "Dune/Dune.epub",
        "Dune/Dune Messiah.epub",
        "Dune/Children of Dune.epub",
      ),
    })
    assert.deepStrictEqual(
      judge({ title: "Dune", authors: ["Frank Herbert"] }, set).selection,
      ["Dune/Dune.epub"],
    )
    // Calibre names: the title, then the series again
    const calibre = release("Dune Collection Box Set", ["Frank Herbert"], {
      files: files(
        "dune_dune_chronicles_.epub",
        "dune_messiah_dune_chronicles_.epub",
      ),
    })
    assert.deepStrictEqual(
      judge({ title: "Dune", authors: ["Frank Herbert"] }, calibre).selection,
      ["dune_dune_chronicles_.epub"],
    )
    const mistborn = release(
      "Mistborn Trilogy Box Set",
      ["Brandon Sanderson"],
      {
        files: [
          { path: "Mistborn Trilogy/Mistborn.epub", size: 900 },
          { path: "Mistborn Trilogy/The Well of Ascension.epub", size: 800 },
          { path: "Mistborn Trilogy/The Hero of Ages.epub", size: 850 },
        ],
      },
    )
    for (const series of [null, { name: "Mistborn", position: 2 }]) {
      assert.deepStrictEqual(
        judge(
          {
            title: "Mistborn: The Well of Ascension",
            authors: ["Brandon Sanderson"],
            series,
          },
          mistborn,
        ).selection,
        ["Mistborn Trilogy/The Well of Ascension.epub"],
      )
    }
  })

  it("does not take a series folder named like its first book", () => {
    const tracks = (book: string) => [`${book}/01.mp3`, `${book}/02.mp3`]
    const asimov = release("Asimov Box Set", ["Isaac Asimov"], {
      kind: "audio",
      files: files(
        ...tracks("Asimov/Foundation/1 - Foundation"),
        ...tracks("Asimov/Foundation/2 - Foundation and Empire"),
        ...tracks("Asimov/I Robot"),
      ),
    })
    assert.deepStrictEqual(
      judge({ title: "Foundation", authors: ["Isaac Asimov"] }, asimov)
        .selection,
      tracks("Asimov/Foundation/1 - Foundation"),
    )
    const loose = release("Asimov Box Set", ["Isaac Asimov"], {
      kind: "audio",
      files: files(
        ...tracks("Asimov/Foundation"),
        ...tracks("Asimov/Foundation/Foundation and Empire"),
      ),
    })
    assert.notDeepStrictEqual(
      judge({ title: "Foundation", authors: ["Isaac Asimov"] }, loose)
        .selection,
      [
        ...tracks("Asimov/Foundation"),
        ...tracks("Asimov/Foundation/Foundation and Empire"),
      ],
    )
  })

  it("tells books of one series apart by their place, not by a shared name", () => {
    const herbert = ["Frank Herbert"]
    const dune = (position: number | null) => ({
      title: "Dune",
      authors: herbert,
      series: position === null ? null : { name: "Dune Chronicles", position },
    })
    const books = release("Dune Box Set", herbert, {
      kind: "audio",
      files: files(
        "FH/Dune/Book 1/01.mp3",
        "FH/Dune/Book 2/01.mp3",
        "FH/Dune/Book 3/01.mp3",
        "FH/Dosadi/01.mp3",
      ),
    })
    assert.strictEqual(judge(dune(1), books).selection, null)
    const foundation = release("Foundation Box Set", ["Isaac Asimov"], {
      files: files(
        "F/Foundation Book 1.epub",
        "F/Foundation Book 2.epub",
        "F/Foundation Book 3.epub",
      ),
    })
    const work = (position: number | null) => ({
      title: "Foundation",
      authors: ["Isaac Asimov"],
      series: position === null ? null : { name: "Foundation", position },
    })
    assert.strictEqual(
      judge(work(null), foundation).excluded,
      "Can't tell which files are this book",
    )
    assert.deepStrictEqual(judge(work(2), foundation).selection, [
      "F/Foundation Book 2.epub",
    ])
    const named = release("Dune Box Set", herbert, {
      files: files(
        "D/Dune - Frank Herbert.epub",
        "D/Dune Book 2 - Frank Herbert.epub",
      ),
    })
    assert.deepStrictEqual(judge(dune(1), named).selection, [
      "D/Dune - Frank Herbert.epub",
    ])
    const flat = release("Foundation Box Set", ["Isaac Asimov"], {
      kind: "audio",
      files: files(
        "F/Foundation Book 1.m4b",
        "F/Foundation Book 2.m4b",
        "F/Foundation Book 3.m4b",
      ),
    })
    assert.strictEqual(
      judge(work(null), flat).excluded,
      "Can't tell which files are this book",
    )
    assert.deepStrictEqual(judge(work(3), flat).selection, [
      "F/Foundation Book 3.m4b",
    ])
  })

  it("never takes a set named for the work plus a span, or numbered sub-folders, as the one book", () => {
    const work = { title: "Foundation", authors: ["Isaac Asimov"] }
    const trilogy = release("Foundation Books 1-3", ["Isaac Asimov"], {
      files: files("F/Foundation Trilogy.epub"),
    })
    assert.strictEqual(
      judge(work, trilogy).excluded,
      "All the books are in one file",
    )
    const volumes = release("Foundation Vol 1-3", ["Isaac Asimov"], {
      facts: { ...NO_FACTS, pack: { value: true, source: "field" } },
    })
    assert.strictEqual(
      judge(work, volumes).excluded,
      "Contains more than one book",
    )
    const dune = {
      title: "Dune",
      authors: ["Frank Herbert"],
      series: { name: "Dune Chronicles", position: 1 },
    }
    const numbered = release("Herbert Box Set", ["Frank Herbert"], {
      kind: "audio",
      files: files(
        "FH/Dune/Dune 1/01.mp3",
        "FH/Dune/Dune 2/01.mp3",
        "FH/Dosadi/01.mp3",
      ),
    })
    const picked = judge(dune, numbered).selection
    assert.ok(
      !picked || picked.every((path) => !path.includes("Dune 2")),
      String(picked),
    )
    // a bare span is a set too, but a title that is itself numbers is not
    const pack = {
      ...NO_FACTS,
      pack: { value: true, source: "field" as const },
    }
    for (const title of [
      "Foundation 1-3",
      "Foundation [1-3]",
      "Foundation #1-3",
      "Foundation 01-03",
    ]) {
      const span = release(title, ["Isaac Asimov"], {
        facts: pack,
        files: files("F/Foundation Trilogy.epub"),
      })
      assert.strictEqual(
        judge(work, span).excluded,
        "All the books are in one file",
        title,
      )
    }
    const kingWork = { title: "11/22/63", authors: ["Stephen King"] }
    assert.deepStrictEqual(
      judge(kingWork, release("11-22-63", ["Stephen King"])),
      { flags: [], excluded: null, selection: null },
    )
    const spanned = release("Dune 1-3", ["Frank Herbert"], {
      kind: "audio",
      facts: pack,
      files: files("D/1/01.mp3", "D/2/01.mp3", "D/3/01.mp3"),
    })
    assert.notStrictEqual(judge(dune, spanned).excluded, null)
    // the book's own tracks next to a numbered sub-folder: two books
    const beside = release("Herbert Box Set", ["Frank Herbert"], {
      kind: "audio",
      files: files(
        "FH/Dune/01.mp3",
        "FH/Dune/02.mp3",
        "FH/Dune/Dune 2/01.mp3",
        "FH/Dosadi/01.mp3",
      ),
    })
    const besidePick = judge(dune, beside).selection
    assert.ok(
      !besidePick || besidePick.every((path) => !path.includes("Dune 2")),
      String(besidePick),
    )
  })

  it("does not take a folder named like the work that holds several books' tracks", () => {
    const dune = {
      title: "Dune",
      authors: ["Frank Herbert"],
      series: { name: "Dune Chronicles", position: 1 },
    }
    const pack = (...paths: string[]) =>
      release("Herbert Box Set", ["Frank Herbert"], {
        kind: "audio",
        facts: { ...NO_FACTS, pack: { value: true, source: "field" } },
        files: files(...paths, "FH/Dosadi/01.mp3"),
      })
    // one m4b per book: the work's own file only
    assert.deepStrictEqual(
      judge(dune, pack("FH/Dune/Dune.m4b", "FH/Dune/Dune Messiah.m4b"))
        .selection,
      ["FH/Dune/Dune.m4b"],
    )
    assert.deepStrictEqual(
      judge(dune, pack("FH/Dune/Dune Book 1.m4b", "FH/Dune/Dune Book 2.m4b"))
        .selection,
      ["FH/Dune/Dune Book 1.m4b"],
    )
    // book places before track numbers: never both books
    for (const tracks of [
      [
        "FH/Dune/Dune 1 - 01.mp3",
        "FH/Dune/Dune 1 - 02.mp3",
        "FH/Dune/Dune 2 - 01.mp3",
      ],
      [
        "FH/Dune/Dune - 01.mp3",
        "FH/Dune/Dune - 02.mp3",
        "FH/Dune/Dune Messiah - 01.mp3",
      ],
    ]) {
      const picked = judge(dune, pack(...tracks)).selection
      assert.ok(
        !picked ||
          picked.every(
            (path) => !path.includes("Messiah") && !path.includes("Dune 2"),
          ),
        String(picked),
      )
    }
    // a book's tracks named for their chapters are still one book
    assert.deepStrictEqual(
      judge(
        dune,
        pack(
          "FH/Dune/Dune - 01 - The Desert Planet.mp3",
          "FH/Dune/Dune - 02 - Muad'Dib.mp3",
        ),
      ).selection,
      [
        "FH/Dune/Dune - 01 - The Desert Planet.mp3",
        "FH/Dune/Dune - 02 - Muad'Dib.mp3",
      ],
    )
    // and keep their own prologue, epilogue and appendix, beside an intro
    const elantris = { title: "Elantris", authors: ["Brandon Sanderson"] }
    const book = [
      "BS/Elantris/Elantris - Prologue.mp3",
      "BS/Elantris/Elantris - Intro.mp3",
      ...[1, 2, 3, 4, 5].map((n) => `BS/Elantris/Elantris - 0${n}.mp3`),
      "BS/Elantris/Elantris - Epilogue.mp3",
      "BS/Elantris/Elantris - Ars Arcanum.mp3",
    ]
    const MB = 1_000_000
    const sized = (path: string) => ({
      path,
      size: /Ars Arcanum|Intro|Prologue|Epilogue/.test(path) ? 8 * MB : 60 * MB,
    })
    const sanderson = release("Sanderson Box Set", ["Brandon Sanderson"], {
      kind: "audio",
      facts: { ...NO_FACTS, pack: { value: true, source: "field" } },
      files: [...book, "BS/Warbreaker/01.mp3"].map(sized),
    })
    assert.deepStrictEqual(judge(elantris, sanderson).selection, book)
    // a smaller sequel or companion beside the book is still another book
    for (const [sequel, size] of [
      ["FH/Dune/Dune Messiah.m4b", 250 * MB],
      ["FH/Dune/Dune - The Road to Dune.m4b", 120 * MB],
    ] as const) {
      const herbert = release("Herbert Box Set", ["Frank Herbert"], {
        kind: "audio",
        facts: { ...NO_FACTS, pack: { value: true, source: "field" } },
        files: [
          { path: "FH/Dune/Dune.m4b", size: 900 * MB },
          { path: sequel, size },
          { path: "FH/Dosadi/01.mp3", size: 300 * MB },
        ],
      })
      assert.deepStrictEqual(
        judge(dune, herbert).selection,
        ["FH/Dune/Dune.m4b"],
        sequel,
      )
    }
    // chapter-named tracks beside a sequel's: never both books
    const chapters = (named: string[]) =>
      release("Herbert Box Set", ["Frank Herbert"], {
        kind: "audio",
        facts: { ...NO_FACTS, pack: { value: true, source: "field" } },
        files: [
          ...named.map((path) => ({
            path,
            size: path.includes("Messiah") ? 120 * MB : 300 * MB,
          })),
          { path: "FH/Dosadi/01.mp3", size: 300 * MB },
        ],
      })
    const titled = judge(
      dune,
      chapters([
        "FH/Dune/Dune - 01 - The Desert Planet.mp3",
        "FH/Dune/Dune - 02 - Muad'Dib.mp3",
        "FH/Dune/Dune Messiah - 01 - The Emperor.mp3",
        "FH/Dune/Dune Messiah - 02 - The Plot.mp3",
      ]),
    ).selection
    assert.ok(
      !titled || titled.every((path) => !path.includes("Messiah")),
      String(titled),
    )
    assert.deepStrictEqual(
      judge(
        dune,
        chapters([
          "FH/Dune/Dune - Chapter 01.mp3",
          "FH/Dune/Dune - Chapter 02.mp3",
          "FH/Dune/Dune Messiah - Chapter 01.mp3",
          "FH/Dune/Dune Messiah - Chapter 02.mp3",
        ]),
      ).selection,
      ["FH/Dune/Dune - Chapter 01.mp3", "FH/Dune/Dune - Chapter 02.mp3"],
    )
  })

  it("reads a series number before the title again, and a bitrate, as no other book", () => {
    const dune = { title: "Dune", authors: ["Frank Herbert"] }
    const ebooks = release("Dune Saga", ["Frank Herbert"], {
      files: files("D/Dune 01 - Dune.epub", "D/Dune 02 - Dune Messiah.epub"),
    })
    assert.deepStrictEqual(judge(dune, ebooks).selection, [
      "D/Dune 01 - Dune.epub",
    ])
    const foundation = {
      title: "Foundation",
      authors: ["Isaac Asimov"],
      series: { name: "Foundation", position: 1 },
    }
    const chronological = release("Foundation Series", ["Isaac Asimov"], {
      files: files(
        "F/Foundation 1 - Prelude to Foundation.epub",
        "F/Foundation 2 - Forward the Foundation.epub",
        "F/Foundation 3 - Foundation.epub",
      ),
    })
    assert.deepStrictEqual(judge(foundation, chronological).selection, [
      "F/Foundation 3 - Foundation.epub",
    ])
    const audio = (...paths: string[]) =>
      release("Herbert Audio", ["Frank Herbert"], {
        kind: "audio",
        facts: { ...NO_FACTS, pack: { value: true, source: "field" } },
        files: files(...paths, "FH/Dosadi/01.mp3"),
      })
    for (const folder of ["FH/Dune 64 kbps", "FH/Dune 1"]) {
      assert.deepStrictEqual(
        judge(dune, audio(`${folder}/01.mp3`, `${folder}/02.mp3`)).selection,
        [`${folder}/01.mp3`, `${folder}/02.mp3`],
        folder,
      )
    }
  })

  it("takes an audiobook's whole folder with its discs, or just its tracks from a shared folder", () => {
    const audio = (paths: string[]) =>
      release("The Expanse Box Set", ["James S A Corey"], {
        kind: "audio",
        files: files(...paths),
      })
    const expanse = { title: "Caliban's War", authors: ["James S. A. Corey"] }
    assert.deepStrictEqual(
      judge(
        expanse,
        audio([
          "Expanse/02 Calibans War/CD1/01.mp3",
          "Expanse/02 Calibans War/CD2/01.mp3",
          "Expanse/01 Leviathan Wakes/01.mp3",
        ]),
      ).selection,
      [
        "Expanse/02 Calibans War/CD1/01.mp3",
        "Expanse/02 Calibans War/CD2/01.mp3",
      ],
    )
    assert.deepStrictEqual(
      judge(
        expanse,
        audio(["Expanse/Calibans War.m4b", "Expanse/Leviathan Wakes.m4b"]),
      ).selection,
      ["Expanse/Calibans War.m4b"],
    )
    const downbelow = [1, 2, 3].map(
      (n) =>
        `Wars/Cherryh C J - Company Wars 03 - Downbelow Station - 0${n} of 12.mp3`,
    )
    const wars = release("Company Wars 1, 4 & 5", ["C J Cherryh"], {
      kind: "audio",
      facts: {
        ...NO_FACTS,
        pack: { value: true, source: "field" },
        series: {
          value: { name: "The Company Wars", position: null },
          source: "field",
        },
      },
      files: files(
        "Wars/Cherryh C J - Company Wars 01 - Heavy Time - 1 of 8.mp3",
        "Wars/Cherryh C J - Company Wars 01 - Heavy Time - 2 of 8.mp3",
        ...downbelow,
      ),
    })
    assert.deepStrictEqual(
      judge({ title: "Downbelow Station", authors: ["C. J. Cherryh"] }, wars)
        .selection,
      downbelow,
    )
  })
})

describe("Kindle formats", () => {
  const author = ["George MacDonald Fraser"]
  const work = { title: "Royal Flash", authors: ["George MacDonald Fraser"] }
  const pack = (...paths: string[]) =>
    release("The Flashman Papers", author, {
      facts: { ...NO_FACTS, pack: { value: true, source: "field" } },
      files: files(...paths),
    })

  it("takes a Kindle-only book, to convert", () => {
    assert.deepStrictEqual(
      judge(
        work,
        release("Royal Flash", author, { files: files("Royal Flash.mobi") }),
      ),
      { flags: ["converted"], excluded: null, selection: null },
    )
  })

  it("leaves a Kindle-only book out when the server can't convert it", () => {
    const kindle = release("Royal Flash", author, {
      files: files("Royal Flash.azw3"),
    })
    assert.strictEqual(
      annotateRelease(kindle, work, false).excluded,
      "Kindle format, and this server can't convert it",
    )
  })

  it("never takes a PDF", () => {
    assert.strictEqual(
      judge(
        work,
        release("Royal Flash", author, { files: files("Royal Flash.pdf") }),
      ).excluded,
      "No EPUB file",
    )
  })

  it("takes one book's Kindle file out of a Kindle pack", () => {
    assert.deepStrictEqual(
      judge(
        work,
        pack(
          "Flashman/01 Flashman.mobi",
          "Flashman/02 Royal Flash.mobi",
          "Flashman/03 Flash for Freedom.mobi",
        ),
      ),
      {
        flags: ["from-collection", "converted"],
        excluded: null,
        selection: ["Flashman/02 Royal Flash.mobi"],
      },
    )
  })

  it("takes a pack's EPUB of the book over its Kindle file", () => {
    assert.deepStrictEqual(
      judge(
        work,
        pack(
          "Flashman/01 Flashman.mobi",
          "Flashman/02 Royal Flash.epub",
          "Flashman/02 Royal Flash.mobi",
        ),
      ).selection,
      ["Flashman/02 Royal Flash.epub"],
    )
  })

  it("takes the Kindle file of a book a mixed pack has no EPUB of", () => {
    assert.deepStrictEqual(
      judge(
        work,
        pack(
          "Flashman/01 Flashman.epub",
          "Flashman/03 Flash for Freedom.epub",
          "Flashman/02 Royal Flash.mobi",
        ),
      ),
      {
        flags: ["from-collection", "converted"],
        excluded: null,
        selection: ["Flashman/02 Royal Flash.mobi"],
      },
    )
  })
})
