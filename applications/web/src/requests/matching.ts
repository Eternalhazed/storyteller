import { authorKey, mergeInitials } from "@/catalog/normalize"

import { type ChosenWork, type Release, type ReleaseFile } from "./types"

/**
 * Compares titles and names: case, accents, apostrophes and punctuation
 * aside, and "H.M.S." the same as "HMS".
 */
export function normalize(text: string): string {
  return mergeInitials(
    text
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/['’]/g, "")
      .replace(/&/g, " and ")
      .replace(/[^a-z0-9]+/g, " ")
      .trim(),
  )
}

export const AUDIO_FILE = /\.(m4b|m4a|mp3|mp4|aac|ogg|opus|flac|wav)$/i
export const EPUB_FILE = /\.epub$/i
/** Kindle formats, used only when converted to EPUB. */
export const KINDLE_TYPES = ["azw3", "mobi", "azw", "prc"]
export const KINDLE_FILE = /\.(?:azw3|mobi|azw|prc)$/i

/** Words that describe a file or a release, never the book in it. */
const NOISE = new Set([
  "unabridged",
  "abridged",
  "retail",
  "epub",
  "kepub",
  "mobi",
  "azw",
  "azw3",
  "pdf",
  "mp3",
  "m4b",
  "m4a",
  "audiobook",
  "ebook",
  "by",
])
const ARTICLES = new Set(["the", "a", "an"])

/** "Book 3", "Vol. 2", "#4": a place in a series, not part of the title. */
const POSITION = /\b(?:book|books|vol|volume|no|number)\s+\d+(?:\s*\d+)?\b/g

function words(text: string): string[] {
  // Brackets carry notes about a release: "(Unabridged)", "[Hornblower 01]".
  const plain = text.replace(/\([^)]*\)|\[[^\]]*\]|\{[^}]*\}/g, " ")
  return (
    normalize(plain)
      .replace(POSITION, " ")
      // a track's place in its book: "03 of 12"
      .replace(/\b\d+ of \d+\b/g, " ")
      // a bitrate or a size: "64 kbps", "320k", "1.2 GB"
      .replace(/\b\d+(?: \d+)? ?(?:kbps|kbit|kbits|khz|k|kb|mb|gb)\b/g, " ")
      // a track's or a chapter's number: "Chapter 01", "Track 12"
      .replace(/\b(?:chapter|track|ch)\s+\d+\b/g, " ")
      .split(" ")
      .filter(Boolean)
  )
}

/**
 * A title reduced to the words that name the book. Names of the author and
 * of the series can be left out: release and file names add them freely
 * ("01 Mr Midshipman Hornblower - C. S. Forester").
 */
function core(text: string, drop: Set<string>, keepDigits: boolean): string {
  let kept = words(text).filter(
    (word) =>
      !NOISE.has(word) && !drop.has(word) && (keepDigits || !/\d/.test(word)),
  )
  while (kept[0] && ARTICLES.has(kept[0])) kept = kept.slice(1)
  return kept.join(" ")
}

/** A title as written, and the part before its subtitle when it has one. */
type Title = { full: string; main: string | null }

/** The names a title goes by: "aka" and "/" give others. */
function titles(title: string): Title[] {
  return title
    .split(/\s+\(?(?:aka|a\.k\.a\.)\s+|\s+\/\s+/i)
    .map((part) => part.replace(/\([^)]*\)?|\[[^\]]*\]|\{[^}]*\}/g, " ").trim())
    .filter(Boolean)
    .map((full) => {
      const end = full.search(/[:;]/)
      return { full, main: end > 0 ? full.slice(0, end) : null }
    })
}

/** Words of a name that a title may carry or drop: "of" and "the" stay. */
function nameWords(names: (string | null | undefined)[]): Set<string> {
  return new Set(
    names.flatMap((name) =>
      name
        ? words(name).filter(
            (word) => !["the", "a", "an", "of", "and"].includes(word),
          )
        : [],
    ),
  )
}

type MatchContext = {
  authors: Set<string>
  series: Set<string>
  /** Series names, whole, to tell "Dune: The Butlerian Jihad" from an edition. */
  seriesNames: string[]
}

function matchContext(release: Release, work: ChosenWork): MatchContext {
  const series = [work.series?.name, release.facts.series?.value.name]
  return {
    authors: nameWords([...work.authors, ...release.authors]),
    series: nameWords(series),
    seriesNames: series.flatMap((name) =>
      name ? [core(name, new Set(), true)] : [],
    ),
  }
}

/** "Volume 1", "Book 2", "#3" after a colon: an entry of a series. */
const SERIES_ENTRY = /\b(?:vol(?:ume)?|book|part|no)\.?\s*\d+|#\s*\d+/i

/** Words that name a series of any kind, beside its own name. */
const SERIES_WORDS = ["series", "saga", "cycle", "chronicles", "sequence"]

/**
 * How surely a name names the confirmed work, or one of its other titles,
 * once series and author names, positions and file notes are set aside:
 *
 * - 2: the whole title ("Babel: Or the Necessity of Violence: An Arcane
 *   History" for "Babel: Or the Necessity of Violence"), the title after a
 *   series prefix ("The Fall of Reach" for "Halo: The Fall of Reach"), or the
 *   title with its series named after a colon ("Leviathan Wakes: The
 *   Expanse, Book 1").
 * - 1: the part of a catalog title before its subtitle, or the title with
 *   an edition's subtitle ("Gates of Fire: An Epic Novel").
 * - 0: anything else. A sequel or companion that merely contains the title
 *   ("Dune Messiah", "Dune: The Butlerian Jihad" for "Dune") is not it.
 */
function matchQuality(
  name: string,
  work: ChosenWork,
  context: MatchContext,
): number {
  const wanted = [work.title, ...(work.altTitles ?? [])].flatMap(titles)
  const found = titles(name)
  const isSeries = (text: string) => {
    const named = core(text, new Set(), true)
    return context.seriesNames.some(
      (series) => series === named || series.startsWith(`${named} `),
    )
  }
  const series = new Set([...context.authors, ...context.series])
  const seriesWords = new Set([...series, ...SERIES_WORDS])
  const modes = [
    { drop: series, digits: false },
    { drop: context.authors, digits: false },
    { drop: series, digits: true },
    { drop: context.authors, digits: true },
  ]
  let best = 0
  for (const { drop, digits } of modes) {
    for (const title of wanted) {
      const target = core(title.full, drop, digits)
      if (!target) continue
      const targetMain = title.main && core(title.main, drop, digits)
      const targetRest =
        title.main &&
        core(title.full.slice(title.main.length + 1), drop, digits)
      for (const each of found) {
        const have = core(each.full, drop, digits)
        if (!have) continue
        if (have === target) return 2
        if (title.main) {
          // the release leaves out the catalog's series prefix, or adds to
          // the whole title; or it is only the part before the subtitle
          if (!each.main && have === targetRest) return 2
          if (have.startsWith(`${target} `)) return 2
          if (!each.main && have === targetMain && !isSeries(title.main)) {
            best = 1
          }
          continue
        }
        if (!each.main || core(each.main, drop, digits) !== target) continue
        const subtitle = each.full.slice(each.main.length + 1)
        // a subtitle naming only the work's own series and place in it
        if (!core(subtitle, seriesWords, false)) return 2
        // an edition's subtitle, unless the part before it is the series
        // and the subtitle the real title
        if (!isSeries(each.main) && !SERIES_ENTRY.test(subtitle)) best = 1
      }
    }
  }
  return best
}

export function releaseNamesWork(release: Release, work: ChosenWork): boolean {
  return matchQuality(release.title, work, matchContext(release, work)) > 0
}

/**
 * The work's whole title inside a file name that adds only series words of
 * its own ("mr_midshipman_hornblower_hornblower_saga_"). A sequel or
 * companion that contains the title ("Dune Messiah") adds words of its own.
 */
function mentionsWork(name: string, work: ChosenWork, context: MatchContext) {
  const extra = new Set([...context.series, ...SERIES_WORDS, ...ARTICLES])
  return [false, true].some((digits) => {
    const found = core(name, context.authors, digits).split(" ")
    return [work.title, ...(work.altTitles ?? [])]
      .flatMap(titles)
      .some((title) => {
        const target = core(title.full, context.authors, digits).split(" ")
        if (!target[0]) return false
        for (let at = 0; at + target.length <= found.length; at++) {
          if (target.every((word, i) => found[at + i] === word)) {
            const rest = [
              ...found.slice(0, at),
              ...found.slice(at + target.length),
            ]
            return rest.every(
              (word) => extra.has(word) || target.includes(word),
            )
          }
        }
        return false
      })
  })
}

/**
 * One person under two spellings: the same surname, and given names that
 * agree or where one is initials of the other ("C. S." and "Cecil Scott").
 * Brian Herbert did not write Frank Herbert's books.
 */
function samePerson(a: string, b: string): boolean {
  const x = authorKey(a).split(" ")
  const y = authorKey(b).split(" ")
  if (x.at(-1) !== y.at(-1)) return false
  if (x.length < 2 || y.length < 2) return true
  const [first = "", other = ""] = [x[0], y[0]]
  return (
    first === other ||
    (first[0] === other[0] && Math.min(first.length, other.length) <= 2)
  )
}

/**
 * Whether the release is by one of the work's authors. Null when either
 * side names nobody.
 */
export function releaseByAuthor(
  release: Release,
  work: ChosenWork,
): boolean | null {
  if (!work.authors.length || !release.authors.length) return null
  return release.authors.some((name) =>
    work.authors.some((author) => samePerson(name, author)),
  )
}

/** "Downbelow Station (1 of 2)": one of several releases that make a book. */
export function isPartialRelease(release: Release): boolean {
  return /\(\s*(?:part\s*)?\d+\s*(?:of|\/)\s*\d+\s*\)|\b(?:part|disc|disk)\s+\d+\s+of\s+\d+\b|(?<!\b(?:book|books|vol|volume)\.?\s*)\b\d+\s*of\s*\d+\s*$/i.test(
    release.title,
  )
}

const COLLECTION_TITLE =
  /\b(?:omnibus|box(?:ed)?\s*set|anthology|complete\s+(?:series|collection|novels)|(?:books|vol(?:ume)?s?)\.?\s*\d+\s*(?:-|to|and|&)\s*\d+)\b/i

/**
 * A bare span of places: "Foundation 1-3", "[1-3]", "#1-3", "01-03". Not one
 * link of a longer chain ("11-22-63") and not a span of years.
 */
const NUMBER_SPAN =
  /(?<!\d\s*-\s*)\b(\d{1,3})\s*(?:-|–|to|&)\s*(\d{1,3})\b(?!\s*-\s*\d)/gi

/** The release's own name says it holds several books ("Books 1-3"). */
export function namesSeveralBooks(release: Release): boolean {
  if (COLLECTION_TITLE.test(release.title)) return true
  return [...release.title.matchAll(NUMBER_SPAN)].some(([, from, to]) => {
    const first = Number(from)
    const last = Number(to)
    return first < last && last - first < 30
  })
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1)
}

function stem(path: string): string {
  return basename(path).replace(/\.[^.]+$/, "")
}

function dirname(path: string): string {
  const end = path.lastIndexOf("/")
  return end < 0 ? "" : path.slice(0, end)
}

/**
 * The places in a series a name gives ("Foundation Book 2", "Vol. 3", "02
 * Lieutenant Hornblower"): books told apart only by these are different
 * books. A track number is not one: only a leading number counts, and only
 * where `leading` says the name is a book's own.
 */
function places(name: string, leading: boolean): number[] {
  const plain = normalize(name.replace(/\([^)]*\)|\[[^\]]*\]|\{[^}]*\}/g, " "))
  const found = [
    ...plain.matchAll(/\b(?:book|books|vol|volume|no|number)\s+(\d+)\b/g),
  ].map((match) => Number(match[1]))
  const first = leading ? /^(\d+)\b/.exec(plain) : null
  if (first && !/^\d+ of \d+/.test(plain)) found.push(Number(first[1]))
  return [...new Set(found)].toSorted((a, b) => a - b)
}

/** One book's worth of files inside a release, named by a file or folder. */
type Unit = { label: string; files: ReleaseFile[]; folder?: string }

/**
 * A release's ebooks: each EPUB file, and each Kindle file of a book the
 * release has no EPUB of. A book is its name without the noise and its
 * place in a series.
 */
function ebookUnits(files: ReleaseFile[], drop: Set<string>): Unit[] {
  const units = (pattern: RegExp) =>
    files
      .filter((file) => pattern.test(file.path) && file.size > 0)
      .map((file) => ({ label: stem(file.path), files: [file] }))
  const book = (unit: Unit) =>
    `${core(unit.label, drop, true)}|${places(unit.label, true).join(",")}`
  const epubs = units(EPUB_FILE)
  const native = new Set(epubs.map(book))
  return [
    ...epubs,
    ...units(KINDLE_FILE).filter((unit) => !native.has(book(unit))),
  ]
}

function audioUnits(files: ReleaseFile[], context: MatchContext): Unit[] {
  const tracks = files.filter(
    (file) => AUDIO_FILE.test(file.path) && file.size > 0,
  )
  const folders = new Set<string>()
  for (const track of tracks) {
    for (let dir = dirname(track.path); dir; dir = dirname(dir)) {
      folders.add(dir)
    }
  }
  // Books that share a folder: their tracks share a name once the track
  // numbers go ("Company Wars 03 - Downbelow Station - 03 of 12").
  const drop = new Set([...context.authors, ...context.series])
  const groups = new Map<string, Unit>()
  for (const track of tracks) {
    const name = stem(track.path)
    const key = `${dirname(track.path)}/${core(name, drop, false)}/${places(name, false).join(",")}`
    const group = groups.get(key)
    if (group) group.files.push(track)
    else groups.set(key, { label: stem(track.path), files: [track] })
  }
  return [
    ...[...folders].map((dir) => ({
      label: basename(dir),
      files: tracks.filter((track) => track.path.startsWith(`${dir}/`)),
      folder: dir,
    })),
    ...groups.values(),
    ...tracks.map((track) => ({ label: stem(track.path), files: [track] })),
  ]
}

function sizeOf(files: ReleaseFile[]): number {
  return files.reduce((sum, file) => sum + file.size, 0)
}

/**
 * More than one book in the release: the source says so, the name says so,
 * or its ebook files are named for different books.
 */
export function isCollection(release: Release, work: ChosenWork): boolean {
  if (release.facts.pack?.value || COLLECTION_TITLE.test(release.title)) {
    return true
  }
  if (release.kind !== "ebook" || !release.files) return false
  const context = matchContext(release, work)
  const drop = new Set([...context.authors, ...context.series])
  const books = new Set(
    ebookUnits(release.files, drop).map((unit) => core(unit.label, drop, true)),
  )
  return books.size > 1
}

export type BookInRelease =
  | { files: ReleaseFile[]; reason: null }
  | { files: null; reason: string }

/** Why a pack is left out while its file list is unknown. */
export const UNLISTED_PACK = "Contains more than one book"
/** Why a pack is left out when reading its file list failed. */
export const UNOPENED_PACK =
  "This collection couldn't be opened to look for the book; search again later"

/** Folder names that split one book: "CD1", "Disc 2", "Part 3". */
const DISC_WORDS = new Set(["cd", "disc", "disk", "part", "side", "tape", "of"])
/** Words a track's name adds that never name another book. */
const TRACK_WORDS = new Set([
  ...DISC_WORDS,
  "track",
  "chapter",
  "prologue",
  "epilogue",
  "introduction",
  "intro",
  "outro",
  "foreword",
  "afterword",
  "preface",
  "interlude",
  "appendix",
  "glossary",
  "dedication",
  "acknowledgements",
  "acknowledgments",
  "credits",
  "bonus",
  "interview",
])

/** "Dune 2 - 01": a book's place before a track number. "Dune 01" is a track. */
function bookNumber(list: string[]): number | null {
  const numbers = list.flatMap((word, i) =>
    /^\d{1,3}$/.test(word) && !DISC_WORDS.has(list[i - 1] ?? "")
      ? [Number(word)]
      : [],
  )
  return numbers.length >= 2 ? (numbers[0] ?? null) : null
}

/**
 * The files of the confirmed work inside a collection, so only they are
 * downloaded: a file, a folder, or tracks named for the book. The surest
 * match wins; two different books matching as surely is no answer. An
 * ebook is its EPUB file, or its Kindle file when the release has no EPUB
 * of it.
 */
export function findBookInRelease(
  release: Release,
  work: ChosenWork,
): BookInRelease {
  const files = release.files
  if (!files) {
    return {
      files: null,
      reason: release.unopened ? UNOPENED_PACK : UNLISTED_PACK,
    }
  }
  const context = matchContext(release, work)
  const drop = new Set([...context.authors, ...context.series])
  const units =
    release.kind === "ebook"
      ? ebookUnits(files, drop)
      : audioUnits(files, context)
  // A folder is one book only when its sub-folders are its discs ("CD1",
  // "Disc 2"): a series folder named like its first book holds the others,
  // and "Book 2" or "Dune 2" under it is another book.
  const disc = (part: string) =>
    normalize(part)
      .split(" ")
      .every(
        (word) =>
          !word ||
          DISC_WORDS.has(word) ||
          /^(?:cd|disc|disk|part|side|tape)?\d+[a-z]?$/.test(word),
      )
  const place = work.series?.position
  let titleWords = words(work.title)
  while (titleWords[0] && ARTICLES.has(titleWords[0])) {
    titleWords = titleWords.slice(1)
  }
  const titleAt = (list: string[], from = 0) => {
    if (!titleWords.length) return -1
    for (let i = from; i + titleWords.length <= list.length; i++) {
      if (titleWords.every((word, j) => list[i + j] === word)) return i
    }
    return -1
  }
  // A small number right after the work's title in a book's own name is
  // another book's place ("Dune 2", "Foundation 2 - Foundation and Empire"),
  // unless the title follows it ("Dune 01 - Dune": a series number). Leading
  // numbers are places `places` reads.
  const afterTitle = (text: string) => {
    const list = words(text)
    const found: number[] = []
    for (let i = titleAt(list); i >= 0; i = titleAt(list, i + 1)) {
      const at = i + titleWords.length
      const next = list[at] ?? ""
      if (!/^\d{1,3}$/.test(next) || Number(next) >= 200) continue
      if (titleAt(list.slice(at + 1)) === 0) continue
      found.push(Number(next))
    }
    return found
  }
  // Without a known place, such a number tells books apart only when another
  // book in the release carries the title with a different one.
  const numbered =
    new Set(
      units
        .filter((unit) => unit.folder !== undefined || release.kind === "ebook")
        .flatMap((unit) => afterTitle(unit.label)),
    ).size > 1
  const extraNumbers = (text: string) =>
    place === null || place === undefined
      ? numbered
        ? afterTitle(text)
        : []
      : afterTitle(text)
  const atPlace = (at: number[]) => at.every((number) => number === place)
  // How a track names the work: what else its name says, a book's place
  // before the track number ("Dune 2 - 01"), a "Book N" place, and whether
  // its other words are a chapter's name after the track number ("Dune - 01 -
  // The Desert Planet") rather than another title ("Dune Messiah - 01").
  const named = (word: string) =>
    !NOISE.has(word) &&
    !drop.has(word) &&
    !ARTICLES.has(word) &&
    !TRACK_WORDS.has(word)
  const identity = (label: string) => {
    const list = words(label)
    const at = titleAt(list)
    if (at < 0) return null
    const after = list.slice(at + titleWords.length).filter(named)
    const rest = [...list.slice(0, at), ...after].filter(
      (word) => !/\d/.test(word) && named(word),
    )
    return {
      rest: rest.join(" "),
      chapter: /^\d+$/.test(after[0] ?? "") && rest.length > 0,
      place: `${bookNumber(list) ?? ""}|${places(label, false).join(",")}`,
    }
  }
  // Tracks that name the work itself beside tracks that name another place
  // ("Dune 1 - 01" and "Dune 2 - 01", "Dune Book 1" and "Dune Book 2"), or
  // another title ("Dune.m4b" and "Dune Messiah.m4b", "Dune - The Road to
  // Dune.m4b"), are two books, whatever folder holds them. A book's own
  // "Prologue" track stays with it, and so do its chapters named after their
  // numbers and a short appendix: anything under a tenth of its own audio.
  const weight = (tracks: ReleaseFile[]) => sizeOf(tracks) || tracks.length
  const mixed = (tracks: ReleaseFile[]) => {
    const groups = new Map<
      string,
      { exact: boolean; place: string; tracks: ReleaseFile[] }
    >()
    for (const track of tracks) {
      const id = identity(stem(track.path))
      if (!id) continue
      // chapters named after their numbers are the work's own tracks
      const rest = id.chapter ? "" : id.rest
      const key = `${rest}|${id.place}`
      const group = groups.get(key)
      if (group) group.tracks.push(track)
      else groups.set(key, { exact: !rest, place: id.place, tracks: [track] })
    }
    const work = [...groups.values()].filter((group) => group.exact)
    if (!work.length) return false
    if (work.length > 1) return true
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const own = work[0]!
    return [...groups.values()].some(
      (group) =>
        group !== own &&
        (group.place !== own.place ||
          weight(group.tracks) * 10 >= weight(own.tracks)),
    )
  }
  const oneBook = (unit: Unit) => {
    const folder = unit.folder
    // a single track's numbers are track numbers, not places
    if (folder === undefined && release.kind !== "ebook") {
      return unit.files.length === 1 || !mixed(unit.files)
    }
    if (!atPlace(extraNumbers(unit.label))) return false
    if (folder === undefined) return true
    if (mixed(unit.files.filter((file) => dirname(file.path) === folder))) {
      return false
    }
    const inner = new Set(
      unit.files
        .map((file) => dirname(file.path))
        .filter((dir) => dir !== folder),
    )
    // the sub-folders that are not discs: at most one, and that one the
    // work itself at the work's place ("Dune 1" and "Dune 2" are two books)
    const named = new Set(
      [...inner].flatMap((dir) =>
        dir
          .slice(folder.length + 1)
          .split("/")
          .filter((part) => !disc(part)),
      ),
    )
    if (named.size > 1) return false
    return [...named].every(
      (part) =>
        matchQuality(part, work, context) > 0 &&
        atPlace(places(part, true)) &&
        atPlace(extraNumbers(part)),
    )
  }
  const placesOf = (unit: Unit) =>
    places(unit.label, release.kind === "ebook" || unit.folder !== undefined)
  const largest = (found: Unit[]) =>
    found.toSorted(
      (a, b) =>
        b.files.length - a.files.length || sizeOf(b.files) - sizeOf(a.files),
    )
  const choose = (found: Unit[]): Unit | "ambiguous" | null => {
    // the outermost folder keeps disc sub-folders together
    const [outer, ...rest] = largest(found)
    if (!outer) return null
    if (
      rest.every((unit) =>
        unit.files.every((file) => outer.files.includes(file)),
      )
    ) {
      return outer
    }
    // Several: the same ebook twice ("Dune.epub", "Dune (retail).epub"), or
    // books of one series told apart by their place, where the work's own
    // place decides. Anything else is no answer.
    const book = (unit: Unit) =>
      `${core(unit.label, drop, true)}|${placesOf(unit).join(",")}`
    if (release.kind === "ebook" && new Set(found.map(book)).size === 1) {
      return outer
    }
    if (place !== null && place !== undefined) {
      const elsewhere = (unit: Unit) => {
        const at = placesOf(unit)
        return at.length > 0 && !at.includes(place)
      }
      const here = found.filter((unit) => !elsewhere(unit))
      if (here.length && here.length < found.length) return choose(here)
    }
    return "ambiguous"
  }

  const scored = units
    .filter(oneBook)
    .map((unit) => ({ unit, quality: matchQuality(unit.label, work, context) }))
  const top = Math.max(0, ...scored.map(({ quality }) => quality))
  let best = choose(
    top
      ? scored.filter(({ quality }) => quality === top).map(({ unit }) => unit)
      : [],
  )
  if (best === null) {
    best = choose(
      units.filter(
        (unit) => oneBook(unit) && mentionsWork(unit.label, work, context),
      ),
    )
  }
  if (release.kind === "ebook" && units.length === 1) {
    return { files: null, reason: "All the books are in one file" }
  }
  const bookFiles =
    release.kind === "ebook"
      ? units.length
      : files.filter((file) => AUDIO_FILE.test(file.path) && file.size > 0)
          .length
  if (best === "ambiguous" || (best && best.files.length === bookFiles)) {
    return { files: null, reason: "Can't tell which files are this book" }
  }
  if (!best)
    return { files: null, reason: "This book is not in the collection" }
  return { files: best.files, reason: null }
}
