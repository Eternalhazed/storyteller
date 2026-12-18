import type {
  ReadiumLink,
  ReadiumLocator,
  ReadiumManifest,
} from "./Readium.types"

export type ContentsSection = {
  href: string
  type?: string | null
  title?: string | null
  linkedTitle?: string | null
  anchors?: Record<string, number>
  headings?: {
    title: string
    fragment?: string | null
    textStart: number
    candidate?: boolean
  }[]
  printed?: string[]
  audioHref?: string | null
  audioStart?: number | null
  unavailable?: boolean
}

type ContentsEntry = {
  locator: ReadiumLocator
  title: string
  depth: number
  offset?: number
}

type Manifest = Pick<ReadiumManifest, "readingOrder" | "toc">

function path(href: string) {
  if (!href || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(href)) return null
  try {
    return decodeURI(new URL(href, "https://reader.local/").pathname)
  } catch {
    return null
  }
}

function* flatten(
  links: ReadiumLink[] = [],
  depth = 0,
): Generator<{ link: ReadiumLink; depth: number }> {
  for (const link of links) {
    yield { link, depth }
    if (link.children) yield* flatten(link.children, depth + 1)
  }
}

function label(value?: string | null) {
  const title = value?.trim()
  return title && !/\.(?:x?html?|xml|mp3|m4[ab])$/i.test(title)
    ? title
    : undefined
}

const normalize = (title: string) =>
  title
    .toLowerCase()
    .replace(/[\s.:,\-–—]+/g, " ")
    .trim()

// Printed page numbers are not EPUB positions. A line only qualifies when a
// later heading or opening paragraph actually matches it, in reading order.
function printedTitles() {
  const lines = new Map<string, { index: number; title: string }>()
  let index = 0
  let last = -1
  return {
    add(line: string) {
      const title = line.replace(/(?:\.{2,}|…+|\s{2,})\s*\d+\s*$/, "").trim()
      if (!title || /^(?:table of )?contents:?$/i.test(title)) return
      const key = normalize(title)
      const chapter = key.match(/^(chapter \S+) /)?.[1]
      const item = { index: index++, title }
      lines.set(key, item)
      if (chapter && !lines.has(chapter)) lines.set(chapter, item)
    },
    match(title: string) {
      const line = lines.get(normalize(title))
      if (!line || line.index <= last) return undefined
      last = line.index
      return line.title
    },
  }
}

function audioTitles(audio?: Manifest | null) {
  const titles = new Map<string, string | null>()
  if (!audio) return titles
  // The read-along TOC can be derived from the broken EPUB TOC itself.
  // Also consider independently titled tracks, but only at their exact start.
  for (const { link } of flatten([
    ...audio.readingOrder,
    ...(audio.toc ?? []),
  ])) {
    const [href, fragment] = link.href.split(/#|%23/i, 2)
    const resource = href && path(href)
    const title = label(link.title)
    const time = fragment
      ? fragment.match(/^t=(?:npt:)?(\d+(?:\.\d+)?)(?:,|$)/)?.[1]
      : "0"
    if (!resource || !title || !time) continue
    const key = `${resource}#${Number(time)}`
    titles.set(key, titles.has(key) && titles.get(key) !== title ? null : title)
  }
  return titles
}

export function buildContents(
  manifest?: Manifest | null,
  sections?: ContentsSection[],
  audio?: Manifest | null,
) {
  const spine: ContentsSection[] = sections ?? manifest?.readingOrder ?? []
  const byPath = new Map<
    string,
    { section: ContentsSection; links: Map<string, ContentsEntry> }
  >()
  for (const section of spine) {
    const key = path(section.href)
    if (key && !section.unavailable)
      byPath.set(key, { section, links: new Map() })
  }
  const published: ContentsEntry[] = []
  let covered = 0
  for (const { link, depth } of flatten(manifest?.toc)) {
    const [href = "", fragment = ""] = link.href.split(/#|%23/i, 2)
    const key = path(href)
    const target = key && byPath.get(key)
    const title = label(link.title)
    if (!target || !title) continue
    const { section, links } = target
    let anchor = ""
    try {
      anchor = decodeURIComponent(fragment)
    } catch {
      continue
    }
    if (links.has(anchor)) continue
    const offset = anchor ? section.anchors?.[anchor] : 0
    if (anchor && section.anchors && typeof offset !== "number") continue
    if (!links.size) covered++
    const locator = {
      href: section.href,
      type: section.type ?? "application/xhtml+xml",
      locations: anchor ? { fragments: [anchor] } : { progression: 0 },
    }
    const entry = { locator, title, depth, ...(offset != null && { offset }) }
    links.set(anchor, entry)
    published.push(entry)
  }
  const first = byPath.values().next().value?.section
  const beginning = first && {
    href: first.href,
    type: first.type ?? "application/xhtml+xml",
    locations: { progression: 0 },
  }
  const sparse = published.length < 3 || covered * 3 < byPath.size * 2
  if (!sparse) return { beginning, entries: published, sparse }

  const entries: ContentsEntry[] = []
  const printed = printedTitles()
  const titles = audioTitles(audio)
  let index = 0
  for (const { section, links } of byPath.values()) {
    index++
    const { href, audioHref, audioStart } = section
    const type = section.type ?? "application/xhtml+xml"
    const rows = Array.from(links.values())
    const occupied = new Set<number>()
    const unlocated = new Set<string>()
    for (const row of rows) {
      if (row.offset == null) unlocated.add(normalize(row.title))
      else occupied.add(row.offset)
    }
    let lastOffset = -1
    for (const heading of section.headings ?? []) {
      const { fragment, textStart } = heading
      const match = printed.match(heading.title)
      const title = match ?? (!heading.candidate && label(heading.title))
      if (!title || lastOffset === textStart) continue
      const firstHeading = lastOffset < 0
      lastOffset = textStart
      if (
        (firstHeading && links.has("")) ||
        (fragment && links.has(fragment)) ||
        occupied.has(textStart) ||
        unlocated.has(normalize(title))
      )
        continue
      const locations = fragment ? { fragments: [fragment] } : { textStart }
      rows.push({
        title,
        depth: 0,
        locator: { href, type, locations },
        offset: textStart,
      })
    }
    if (rows.length) {
      rows.sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0))
      for (const row of rows) entries.push(row)
    } else {
      const sectionTitle = label(section.linkedTitle) ?? label(section.title)
      // Only an exact SMIL start identifies a corresponding audio chapter.
      const spoken =
        audioHref && audioStart != null
          ? titles.get(`${path(audioHref)}#${audioStart}`)
          : null
      entries.push({
        title: sectionTitle ?? spoken ?? `Section ${index}`,
        depth: 0,
        locator: { href, type, locations: { progression: 0 } },
      })
    }
    section.printed?.forEach(printed.add)
  }
  return { beginning, entries, sparse }
}

export function currentContentsIndex(
  entries: ContentsEntry[],
  locator?: ReadiumLocator,
) {
  if (!locator) return -1
  const resource = path(locator.href)
  const fragment = locator.locations?.fragments?.[0]
  const offset = locator.locations?.textStart
  let current = -1
  for (const [i, entry] of entries.entries()) {
    if (
      entry.locator.href !== locator.href &&
      path(entry.locator.href) !== resource
    )
      continue
    const locations = entry.locator.locations
    if (fragment && locations?.fragments?.[0] === fragment) return i
    if (
      current === -1 ||
      (offset != null && entry.offset != null && entry.offset <= offset)
    )
      current = i
  }
  return current
}
