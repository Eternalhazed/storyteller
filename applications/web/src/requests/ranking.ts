import {
  AUDIO_FILE,
  EPUB_FILE,
  KINDLE_FILE,
  KINDLE_TYPES,
  findBookInRelease,
  isCollection,
  isPartialRelease,
  namesSeveralBooks,
  normalize,
  releaseByAuthor,
  releaseNamesWork,
} from "./matching"
import {
  type ChosenWork,
  type Release,
  type ReleaseFile,
  type RequestFormat,
} from "./types"

/** Shown next to a release so the reader knows what they are picking. */
export type ReleaseFlag =
  | "abridged"
  | "dramatized"
  | "pack"
  | "from-collection"
  | "few-seeders"
  | "narrator-unverified"
  | "title-differs"
  | "author-differs"
  /** Only in a Kindle format: converted to EPUB when it arrives. */
  | "converted"

export type RankedRelease = Release & {
  flags: ReleaseFlag[]
  /** Why it can never be recommended, or null. Still listed when set. */
  excluded: string | null
  /**
   * The files of the requested book when the release is a collection, so
   * only they are downloaded; null for the whole release.
   */
  selection: ReleaseFile[] | null
}

export type RankingContext = {
  work: ChosenWork
  /** Narrators of the reader's other books in this series, if any. */
  editionNarrators: string[]
  /** Whether this server can convert Kindle formats to EPUB. */
  canConvert: boolean
}

/** Why a Kindle-only release is left out while it cannot be converted. */
export const NO_CONVERTER = "Kindle format, and this server can't convert it"
/** Why a Kindle-only release is left out while an EPUB can be had. */
export const EPUB_AVAILABLE = "Kindle format; an EPUB is available"

export type Recommendation = {
  ebook: RankedRelease | null
  audio: RankedRelease | null
  /** Built from the rules that decided it, most important first. */
  reasons: string[]
}

/** Seeders below this are flagged; zero never reaches the reader. */
const FEW_SEEDERS = 3

/** Audio this thin or thinner is not worth listening to. */
const MIN_BITRATE_KBPS = 32

function namesMatch(a: string, b: string): boolean {
  return normalize(a) === normalize(b)
}

function audioFiles(release: Release): ReleaseFile[] | null {
  return release.files?.filter((file) => AUDIO_FILE.test(file.path)) ?? null
}

function hasFileType(release: Release, type: string): boolean | null {
  const types = release.facts.fileTypes?.value
  if (types) return types.some((each) => each.toLowerCase() === type)
  const files = release.files
  if (files) {
    return files.some((file) => file.path.toLowerCase().endsWith(`.${type}`))
  }
  return null
}

/**
 * The ebook would be converted: the files it takes hold a Kindle file and
 * no EPUB. Without a file list, the file types the source gives decide.
 */
function needsConversion(
  release: Release,
  selection: ReleaseFile[] | null,
): boolean {
  const files = selection ?? release.files
  if (files) {
    return (
      !files.some((file) => EPUB_FILE.test(file.path)) &&
      files.some((file) => KINDLE_FILE.test(file.path))
    )
  }
  const types = release.facts.fileTypes?.value.map((type) => type.toLowerCase())
  return (
    !!types &&
    !types.includes("epub") &&
    types.some((type) => KINDLE_TYPES.includes(type))
  )
}

export function narratorMatches(
  release: Pick<Release, "facts">,
  narrators: string[],
): boolean {
  // Only a structured field can certify a narrator.
  const fact = release.facts.narrators
  if (fact?.source !== "field") return false
  return fact.value.some((name) =>
    narrators.some((wanted) => namesMatch(name, wanted)),
  )
}

function isSingleM4b(release: RankedRelease): boolean {
  if (hasFileType(release, "m4b") !== true) return false
  const tracks = release.selection ?? audioFiles(release)
  return tracks ? tracks.length === 1 : true
}

/** One release judged as the request picker shows it: flags, exclusion, files. */
export function annotateRelease(
  release: Release,
  work: ChosenWork,
  canConvert: boolean,
): RankedRelease {
  const flags: ReleaseFlag[] = []
  let excluded: string | null = null
  let selection: ReleaseFile[] | null = null
  const { facts } = release
  const namesWork = releaseNamesWork(release, work)

  if (facts.abridged?.value) flags.push("abridged")
  if (facts.dramatized?.value) flags.push("dramatized")
  if (isCollection(release, work)) {
    const book = findBookInRelease(release, work)
    if (book.files) {
      selection = book.files
      flags.push("from-collection")
    } else if (!namesWork || namesSeveralBooks(release)) {
      // A pack named for this very work is the work, however it is tagged,
      // unless its name says several books ("Foundation Books 1-3").
      flags.push("pack")
      excluded = book.reason
    }
  }
  if (release.seeders < FEW_SEEDERS) flags.push("few-seeders")
  if (release.kind === "audio" && facts.narrators?.source !== "field") {
    flags.push("narrator-unverified")
  }
  // a pack's name lists several books; its own flag already says so
  if (!selection && !namesWork && !flags.includes("pack")) {
    flags.push("title-differs")
  }
  if (releaseByAuthor(release, work) === false) flags.push("author-differs")
  if (isPartialRelease(release)) excluded = "Only part of the book"

  if (release.kind === "ebook") {
    if (needsConversion(release, selection)) {
      flags.push("converted")
      if (!canConvert) excluded = NO_CONVERTER
    } else if (hasFileType(release, "epub") === false) {
      excluded = "No EPUB file"
    }
  }
  if (
    release.kind === "audio" &&
    facts.bitrateKbps &&
    facts.bitrateKbps.value <= MIN_BITRATE_KBPS
  ) {
    excluded = `Audio at ${facts.bitrateKbps.value} kbps`
  }
  // Both are BCP 47 tags; "en" and "en-GB" are the same language here.
  const primary = (tag: string) => tag.toLowerCase().split(/[-_]/)[0]
  const language = work.language
  if (
    language &&
    facts.language &&
    primary(facts.language.value) !== primary(language)
  ) {
    excluded = `In another language (${facts.language.value})`
  }

  return { ...release, flags, excluded, selection }
}

/**
 * Comparison by the recommendation rules, most important first: an EPUB
 * over a Kindle file to convert, the reader's edition (narrator),
 * unabridged, a single chaptered M4B over loose files, more seeders. Equal
 * releases keep the adapter's order, which puts its preferred source first.
 */
function compare(
  a: RankedRelease,
  b: RankedRelease,
  context: RankingContext,
): number {
  const rules: ((release: RankedRelease) => number)[] = [
    (release) => (release.excluded ? 0 : 1),
    (release) => (release.flags.includes("title-differs") ? 0 : 1),
    (release) => (release.flags.includes("author-differs") ? 0 : 1),
    (release) => (release.flags.includes("converted") ? 0 : 1),
    (release) => (narratorMatches(release, context.editionNarrators) ? 1 : 0),
    // unabridged when known, then unknown, then abridged
    (release) =>
      release.facts.abridged === null
        ? 1
        : release.facts.abridged.value
          ? 0
          : 2,
    // a book of its own over one taken out of a collection
    (release) => (release.selection ? 0 : 1),
    (release) => (isSingleM4b(release) ? 1 : 0),
    (release) => release.seeders,
  ]
  for (const rule of rules) {
    const difference = rule(b) - rule(a)
    if (difference) return difference
  }
  return 0
}

/**
 * The releases a reader may pick from, best first. Releases nobody shares
 * are dropped; excluded ones stay listed, flagged, at the end. A Kindle
 * file is only taken when no EPUB can be.
 */
export function rankReleases(
  releases: Release[],
  kind: RequestFormat,
  context: RankingContext,
): RankedRelease[] {
  const ranked = releases
    .filter((release) => release.kind === kind && release.seeders > 0)
    .map((release) =>
      annotateRelease(release, context.work, context.canConvert),
    )
  const native = ranked.some(
    (release) =>
      isRecommendable(release) && !release.flags.includes("converted"),
  )
  return (
    native
      ? ranked.map((release) =>
          release.flags.includes("converted") && !release.excluded
            ? { ...release, excluded: EPUB_AVAILABLE }
            : release,
        )
      : ranked
  ).toSorted((a, b) => compare(a, b, context))
}

export function isRecommendable(release: RankedRelease): boolean {
  return (
    !release.excluded &&
    !release.flags.includes("title-differs") &&
    !release.flags.includes("author-differs")
  )
}

/** One recommended ebook and audiobook, and the reason line for them. */
export function recommendPair(
  ebooks: RankedRelease[],
  audios: RankedRelease[],
  context: RankingContext,
): Recommendation {
  const ebook = ebooks.find(isRecommendable) ?? null
  const audio = audios.find(isRecommendable) ?? null
  const reasons: string[] = []

  if (audio) {
    if (narratorMatches(audio, context.editionNarrators)) {
      reasons.push("Same narrator as your other books in this series")
    } else if (audio.flags.includes("narrator-unverified")) {
      reasons.push("Narrator not verified")
    }
    if (audio.facts.abridged?.value === false) reasons.push("Unabridged")
    if (isSingleM4b(audio)) reasons.push("One chaptered file")
    reasons.push(sharedBy(audio))
  }
  if (ebook && (!audio || ebook.flags.includes("few-seeders"))) {
    reasons.push(`Ebook: ${sharedBy(ebook)}`)
  }
  if (ebook?.flags.includes("converted")) {
    reasons.push("Ebook converted from Kindle format")
  }

  return { ebook, audio, reasons }
}

/** How many people share a version, in the reader's words. */
function sharedBy(release: RankedRelease): string {
  const people = `${release.seeders} ${release.seeders === 1 ? "person" : "people"} sharing`
  return release.flags.includes("few-seeders") ? `only ${people}` : people
}
