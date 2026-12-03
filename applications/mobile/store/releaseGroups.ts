import { type RankedRelease } from "@storyteller/web/src/requests/ranking"
import { type ChosenWork } from "@storyteller/web/src/requests/types"

/** Versions of one book that a reader would think of as the same choice. */
export type ReleaseGroup = {
  key: string
  /** Short enough for a chip: "Jim Dale", "Hugh Laurie, Indira Varma and 13 others". */
  label: string
  /** Every narrator, when the label had to shorten the list. */
  fullNames: string | null
  /** Language name, when it isn't the language the book is wanted in. */
  language: string | null
  /** Best ranked first, as the server ranked them. */
  releases: RankedRelease[]
}

/** Edition words uploaders put in titles, and how the picker names them. */
const EDITIONS: [RegExp, string][] = [
  [/\bcollector'?s\b/i, "Collector's edition"],
  [/\bfull[\s-]colou?r\b/i, "Full colour"],
  [/\billustrated\b|\billustrations\b/i, "Illustrated"],
  [/\bannotated\b/i, "Annotated"],
  [/\banniversary\b/i, "Anniversary edition"],
  [/\bdeluxe\b/i, "Deluxe edition"],
  [/\bspecial edition\b/i, "Special edition"],
  [/\bdefinitive edition\b/i, "Definitive edition"],
  [/\benhanced\b/i, "Enhanced edition"],
  [/\brevised\b|\bupdated edition\b/i, "Revised"],
  [/\bauthor'?s preferred text\b/i, "Author's preferred text"],
  [/\b(?:uncut|unexpurgated)\b/i, "Uncut"],
  [/\b(?:expanded|extended) edition\b/i, "Expanded"],
  [/\b(?:original|first) (?:edition|text|version)\b/i, "Original text"],
  [/\b(?<!un)abridged\b/i, "Abridged"],
  [/\bgraphic novel\b/i, "Graphic novel"],
  [/\byoung readers?\b|\badapted for young\b/i, "Young readers"],
  [/\btie[\s-]in\b/i, "Tie-in edition"],
  [/\b(?:uk|british) edition\b/i, "UK edition"],
  [/\b(?:us|american) edition\b/i, "US edition"],
]

/** Label of the group whose titles name no edition. */
export const NO_EDITION = "No edition named"

const LANGUAGE_NAMES: Record<string, string> = {
  cs: "Czech",
  da: "Danish",
  de: "German",
  en: "English",
  es: "Spanish",
  fi: "Finnish",
  fr: "French",
  hu: "Hungarian",
  it: "Italian",
  ja: "Japanese",
  ko: "Korean",
  nb: "Norwegian",
  nl: "Dutch",
  no: "Norwegian",
  pl: "Polish",
  pt: "Portuguese",
  ru: "Russian",
  sv: "Swedish",
  tr: "Turkish",
  zh: "Chinese",
}

function plain(text: string) {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
}

/** Edition words in a release title, e.g. `["Collector's edition"]`. */
export function editionLabels(title: string): string[] {
  return EDITIONS.filter(([pattern]) => pattern.test(title)).map(
    ([, label]) => label,
  )
}

/** Whether the row needs its own title: only when it isn't the book's title. */
export function showsOwnTitle(release: RankedRelease, work: ChosenWork) {
  return plain(release.title) !== plain(work.title)
}

function primary(tag: string) {
  return tag.toLowerCase().split("-")[0] ?? tag
}

/**
 * The release's language, named, when it differs from the language the book
 * is wanted in (English when the catalog didn't say).
 */
export function otherLanguage(release: RankedRelease, work: ChosenWork) {
  const tag = release.facts.language?.value
  if (!tag || primary(tag) === primary(work.language ?? "en")) return null
  // Hermes has no Intl.DisplayNames, so the common languages are named here.
  return LANGUAGE_NAMES[primary(tag)] ?? tag.toUpperCase()
}

function names(release: RankedRelease) {
  const seen = new Set<string>()
  return (release.facts.narrators?.value ?? []).filter((name) => {
    const key = plain(name)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** "A", "A & B", "A, B & C", then "A, B and 13 others". */
export function narratorLabel(list: string[]) {
  if (list.length <= 1) return list[0] ?? "Narrator unknown"
  if (list.length <= 3)
    return `${list.slice(0, -1).join(", ")} & ${list.at(-1)}`
  return `${list[0]}, ${list[1]} and ${list.length - 2} others`
}

type Draft = ReleaseGroup & {
  members: Set<string>
  unknown: boolean
  firstIndex: number
}

function sameCast(left: Set<string>, right: Set<string>) {
  // One uploader lists a whole cast, another only its leads.
  if (left.size < 3 || right.size < 3) return false
  let shared = 0
  for (const name of left) if (right.has(name)) shared++
  return shared / Math.min(left.size, right.size) >= 0.75
}

/** Usable groups first, unknown narrators after them, then in ranked order. */
function ordered(drafts: Draft[]): ReleaseGroup[] {
  const rank = (group: Draft) => [
    group.releases.every((release) => release.excluded !== null) ? 1 : 0,
    group.unknown ? 1 : 0,
    group.firstIndex,
  ]
  return drafts
    .map((group) => ({ group, rank: rank(group) }))
    .sort(
      ({ rank: a }, { rank: b }) =>
        a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!,
    )
    .map(({ group: { key, label, fullNames, language, releases } }) => ({
      key,
      label,
      fullNames,
      language,
      releases,
    }))
}

/**
 * Audiobook versions grouped by who reads them. Casts that differ only in how
 * many names an uploader listed count as one recording; unknown narrators
 * come last.
 */
export function narratorGroups(
  releases: RankedRelease[],
  work: ChosenWork,
): ReleaseGroup[] {
  const groups: Draft[] = []
  releases.forEach((release, index) => {
    const list = names(release)
    const members = new Set(list.map(plain))
    const language = otherLanguage(release, work)
    const key = `${language ?? ""}|${[...members].sort().join(";")}`
    const group = groups.find(
      (candidate) =>
        candidate.key === key ||
        (candidate.language === language &&
          sameCast(candidate.members, members)),
    )
    if (group) {
      group.releases.push(release)
      return
    }
    groups.push({
      key,
      label: narratorLabel(list),
      fullNames: list.length > 3 ? list.join(", ") : null,
      language,
      releases: [release],
      members,
      unknown: !list.length,
      firstIndex: index,
    })
  })
  return ordered(groups)
}

/** Ebook versions grouped by the edition their title names. */
export function editionGroups(
  releases: RankedRelease[],
  work: ChosenWork,
): ReleaseGroup[] {
  const groups: Draft[] = []
  releases.forEach((release, index) => {
    const labels = editionLabels(release.title)
    const language = otherLanguage(release, work)
    const key = `${language ?? ""}|${labels.join(";")}`
    const group = groups.find((candidate) => candidate.key === key)
    if (group) {
      group.releases.push(release)
      return
    }
    groups.push({
      key,
      label: labels.length ? labels.join(" · ") : NO_EDITION,
      fullNames: null,
      language,
      releases: [release],
      members: new Set(),
      unknown: false,
      firstIndex: index,
    })
  })
  return ordered(groups)
}
