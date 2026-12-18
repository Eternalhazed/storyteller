import { posix } from "node:path"

import {
  type Document,
  type Element,
  type EpubReader,
  type Node,
  isElement,
  parse,
} from "@storyteller/epub"

import { logger } from "@/logging"

import { DOCUMENT_LIMIT, local } from "./archive"
import { type Bounds, probe, rasterBytes } from "./images"

const mapWord = /(?<!\p{L})(?:world|city|town|battle)?maps?(?!\p{L})/iu
const excluded =
  /(?<!\p{L})(?:(?:front|back|book)?cover(?:image)?|logo|icon|thumb(?:nail)?|ornament|decor(?:ation|ative)?|divider|separator|flourish|border|bullet|spacer|(?:bit|road|site)map|(?:mind|heat|concept)[\s-]?map)s?(?!\p{L})/iu
const mapCaption = /^maps?(?:\s+of\b|\s*\d|\s*[:.-]|$)/i
const imageTag = /<(?:[\w.-]+:)?(?:img|image|object)\b/i
const raster = /\.(?:jpe?g|jpe|png|webp|bmp|gif)$/i
const markup = /\.(?:xhtml|html?|svg)$/i
const MAX_MAPS = 64
const MAX_CANDIDATES = 512
const EDGE = 0.02
const MAP_THRESHOLD = 0.5
const MAX_DECISIONS = 12

// Count text in document order, including image-free chapters. Resource-only
// pictures have no reading position and must not be sent to a provider.
function spineText(
  doc: Document,
  start: number,
  positions: Map<Element, number>,
) {
  const root = doc.getElementsByTagNameNS("*", "body")[0] ?? doc.documentElement
  let node: Node | null = root
  while (node) {
    if (node.nodeType === 3 || node.nodeType === 4)
      start += node.nodeValue?.trim().length ?? 0
    else if (
      isElement(node) &&
      /^(img|image|object)$/i.test(node.localName ?? "")
    )
      positions.set(node, start)
    if (node.firstChild) {
      node = node.firstChild
      continue
    }
    while (node && node !== root && !node.nextSibling) node = node.parentNode
    if (!node || node === root) break
    node = node.nextSibling
  }
  return start
}

function isMap(text: string) {
  return mapWord.test(text) && !excluded.test(text)
}

function label(value?: string | null) {
  return value?.slice(0, 160).replace(/\s+/g, " ").trim() ?? ""
}

function text(node?: Element | null) {
  return node?.textContent?.replace(/\s+/g, " ").trim() ?? ""
}

function siblingCaption(
  element: Element,
  direction: "nextSibling" | "previousSibling",
) {
  let node = element[direction]
  while (node && !isElement(node)) node = node[direction]
  if (!node) return null
  if (
    node.getAttribute("class")?.toLowerCase().includes("caption") ||
    node.localName === "figcaption"
  )
    return text(node)
  if (node.localName !== "p") return null
  const value = text(node)
  return value.length <= 120 && mapCaption.test(value) ? value : null
}

function imageLabels(node: Element, doc: Document) {
  let svg: Element | undefined
  let figure: Element | undefined
  for (let el: Element | null = node; el; el = el.parentElement) {
    if (el.hasAttribute("xml:base")) return null
    if (el.localName === "svg") svg ??= el
    if (el.localName === "figure") figure ??= el
  }
  const parent = svg ?? node.parentElement ?? node
  const wrappers = [node, parent, figure].flatMap((el) => [
    el?.getAttribute("id") ?? "",
    el?.getAttribute("class") ?? "",
  ])
  if (wrappers.some((value) => excluded.test(value))) return null
  const ref = node.getAttribute("aria-labelledby")
  const labels = [
    node.getAttribute("alt"),
    node.getAttribute("aria-label"),
    node.getAttribute("title"),
    ref && text(doc.getElementById(ref)),
    svg?.getAttribute("aria-label"),
    text(svg?.getElementsByTagNameNS("*", "title")[0]),
    text(svg?.getElementsByTagNameNS("*", "desc")[0]),
    figure?.getAttribute("aria-label"),
    text(figure?.getElementsByTagNameNS("*", "figcaption")[0]),
    siblingCaption(node, "nextSibling"),
    siblingCaption(parent, "nextSibling"),
    siblingCaption(node, "previousSibling"),
    siblingCaption(parent, "previousSibling"),
  ]
    .map(label)
    .filter(Boolean)
  if (labels.some((value) => excluded.test(value) && !mapWord.test(value)))
    return null
  return { labels, wrapper: wrappers.some(isMap) }
}

type Candidate = {
  path: string
  bounds: Bounds
  title: string | undefined
  caption: string | undefined
  position: number | undefined
  read: () => Promise<Uint8Array>
}

export async function discoverMaps(
  epub: EpubReader,
  sizes: Map<string, number>,
  classify?: (image: Uint8Array) => Promise<number>,
) {
  const root = await epub.getRootfile()
  const manifest = Object.values(await epub.getManifest()).slice(0, 8192)
  const spine = (await epub.getSpineItems()).slice(0, 2048)
  const readingOrder = new Set(spine.map((item) => local(root, item.href)))
  let textLength = 0
  const covers = new Set<string>()
  const titles = new Map<string, string>()
  const anchors = new Map<string, Map<string, string>>()
  const ids = new Map<string, string>()
  const assets = new Set<string>()
  const candidates = new Map<string, Candidate | null>()
  let bytesLeft =
    48 * 1024 * 1024 -
    (sizes.get(root) ?? 0) -
    (sizes.get("META-INF/container.xml") ?? 0)
  let imagesLeft = 4096
  let mapCount = 0

  const opf = await epub.getPackageDocument()
  const coverId = Array.from(opf.getElementsByTagNameNS("*", "meta"))
    .find((el) => el.getAttribute("name") === "cover")
    ?.getAttribute("content")
  const spineToc = opf
    .getElementsByTagNameNS("*", "spine")[0]
    ?.getAttribute("toc")
  let nav: string | undefined
  let ncx: string | undefined
  for (const item of [...spine, ...manifest]) {
    const path = local(root, item.href)
    if (!path || !sizes.has(path)) continue
    ids.set(path, item.id)
    if (item.properties?.includes("nav")) nav = path
    if (
      spineToc
        ? item.id === spineToc
        : item.mediaType === "application/x-dtbncx+xml"
    )
      ncx = path
    if (item.id === coverId || item.properties?.includes("cover-image"))
      covers.add(path)
    else if (isMap(item.id)) titles.set(path, "Map")
    if (
      markup.test(path) ||
      raster.test(path) ||
      item.mediaType === "application/xhtml+xml" ||
      item.mediaType === "text/html"
    )
      assets.add(path)
  }
  if (![...assets].some((path) => raster.test(path) && !covers.has(path)))
    return []

  function read(path: string) {
    const id = ids.get(path)
    if (id) return epub.readItemContents(id)
    // Some SVGs reference a ZIP entry the OPF omitted.
    const href = posix
      .relative(posix.dirname(root), path)
      .split("/")
      .map(encodeURIComponent)
      .join("/")
    return epub.readFileContents(href)
  }

  async function document(path: string, requireImage: boolean) {
    const size = sizes.get(path)
    if (!size || size > Math.min(bytesLeft, DOCUMENT_LIMIT)) return null
    bytesLeft -= size
    try {
      const xml = new TextDecoder().decode(await read(path))
      if (requireImage && !imageTag.test(xml)) return null
      return parse(xml, /\.html?$/i.test(path) ? "text/html" : "text/xml")
    } catch (err) {
      logger.warn({ msg: "Skipping unreadable map document", path, err })
      return null
    }
  }

  // Resolve raw links against the referring nav/NCX before any URL normalization
  // can discard an above-root traversal. Process child titles before parents.
  let tocLeft = 4096
  function indexContents(parent: Element, from: string, depth = 0) {
    if (depth > 24) return
    for (const entry of parent.children) {
      if (tocLeft <= 0) return
      const kind = entry.localName?.toLowerCase()
      if (kind === "ol") {
        indexContents(entry, from, depth)
        continue
      }
      if (kind !== "navpoint" && kind !== "li") continue
      tocLeft--
      indexContents(entry, from, depth + 1)
      const children = Array.from(entry.children)
      const link = children.find(
        (el) => el.localName === (kind === "li" ? "a" : "content"),
      )
      const href = link?.getAttribute(kind === "li" ? "href" : "src")
      const title = label(
        text(
          kind === "li"
            ? link
            : children.find((el) => el.localName === "navLabel"),
        ),
      )
      if (!href || !isMap(title)) continue
      const target = local(from, href)
      if (!target || !sizes.has(target)) continue
      const fragment = href.split("#")[1]
      if (!fragment) titles.set(target, title)
      else {
        const marks = anchors.get(target) ?? new Map<string, string>()
        try {
          marks.set(decodeURIComponent(fragment), title)
        } catch {
          continue
        }
        anchors.set(target, marks)
      }
    }
  }
  if (nav) {
    const doc = await document(nav, false)
    const toc = Array.from(doc?.getElementsByTagNameNS("*", "nav") ?? []).find(
      (el) =>
        el.getAttribute("epub:type") === "toc" ||
        el.getAttribute("role") === "doc-toc",
    )
    if (toc) indexContents(toc, nav)
  }
  if (ncx && tocLeft === 4096) {
    const doc = await document(ncx, false)
    const toc =
      doc?.getElementsByTagNameNS("*", "navMap")[0] ??
      doc?.getElementsByTagNameNS("*", "navmap")[0]
    if (toc) indexContents(toc, ncx)
  }

  function hint(path: string) {
    const title = titles.get(path)
    if (title) return title
    const name = posix.parse(path).name
    if (isMap(name)) return label(name.replaceAll("_", " "))
    return isMap(posix.basename(posix.dirname(path))) ? "Map" : undefined
  }

  async function offer(
    path: string,
    title?: string,
    caption?: string,
    position?: number,
  ) {
    let candidate = candidates.get(path)
    if (candidate === undefined) {
      const size = sizes.get(path)
      if (candidates.size >= MAX_CANDIDATES || !size || size > 32 * 1024 * 1024)
        return
      const bounds = await probe(await read(path))
      if (
        !bounds ||
        Math.min(bounds.width, bounds.height) < 128 ||
        Math.max(bounds.width, bounds.height) < 256 ||
        Math.max(bounds.width, bounds.height) > 32768
      ) {
        candidates.set(path, null)
        return
      }
      candidate = {
        path,
        bounds,
        title: undefined,
        caption,
        position,
        read: async () => rasterBytes(await read(path), bounds),
      }
      candidates.set(path, candidate)
    }
    if (!candidate || candidate.title) return
    // Preserve insertion order if a later reference supplies the first label.
    candidate.title = title ?? hint(path)
    if (candidate.title) mapCount++
  }

  async function scan(
    path: string,
    inherited?: string,
    inheritedPosition?: number,
  ): Promise<void> {
    const inSpine =
      classify && inheritedPosition === undefined && readingOrder.has(path)
    if (!imagesLeft && !inSpine) return
    const doc = await document(path, !inSpine)
    if (!doc) return
    const positions = new Map<Element, number>()
    if (inSpine) textLength = spineText(doc, textLength, positions)
    if (
      !imagesLeft ||
      (inSpine && !positions.size) ||
      Array.from(doc.getElementsByTagNameNS("*", "base")).some((el) =>
        el.hasAttribute("href"),
      )
    )
      return
    const title = label(
      text(
        doc
          .getElementsByTagNameNS("*", "head")[0]
          ?.getElementsByTagNameNS("*", "title")[0],
      ),
    )
    const page =
      inherited ??
      hint(path) ??
      (mapCaption.test(title) && isMap(title) ? title : undefined)
    const marks = anchors.get(path)
    let section: string | undefined
    let heading: string | undefined
    for (const node of doc.getElementsByTagName("*")) {
      if (mapCount >= MAX_MAPS || !imagesLeft) return
      section = marks?.get(node.getAttribute("id") ?? "") ?? section
      const kind = node.localName?.toLowerCase() ?? ""
      if (/^h[1-6]$/.test(kind)) {
        const value = label(text(node))
        heading = isMap(value) ? value : undefined
        continue
      }
      if (kind !== "img" && kind !== "image" && kind !== "object") continue
      imagesLeft--
      const ref =
        kind === "img"
          ? node.getAttribute("src")
          : kind === "object"
            ? node.getAttribute("data")
            : node.getAttribute("href")?.trim() ||
              node.getAttribute("xlink:href")
      const target = ref && local(path, ref)
      if (
        !target ||
        !sizes.has(target) ||
        covers.has(target) ||
        excluded.test(posix.parse(target).name)
      )
        continue
      if (
        !raster.test(target) &&
        (!/\.svg$/i.test(target) || /\.svg$/i.test(path))
      )
        continue
      const info = imageLabels(node, doc)
      if (!info) continue
      const { labels, wrapper } = info
      const clue =
        labels.find((value) => isMap(value) && value.length > 4) ??
        section ??
        heading ??
        page ??
        hint(target) ??
        labels.find(isMap) ??
        (wrapper ? "Map" : undefined)
      const name = clue && (labels.find((value) => !isMap(value)) ?? clue)
      const position = inheritedPosition ?? positions.get(node)
      if (/\.svg$/i.test(target)) await scan(target, name, position)
      else await offer(target, name, labels[0], position)
      heading = section = undefined
    }
  }

  for (const path of assets) {
    if (mapCount >= MAX_MAPS) break
    if (covers.has(path) || excluded.test(posix.parse(path).name)) continue
    if (raster.test(path)) {
      if (readingOrder.has(path) || hint(path))
        await offer(
          path,
          undefined,
          undefined,
          readingOrder.has(path) ? textLength : undefined,
        )
    } else await scan(path)
  }
  let decisions = 0
  const maps = []
  for (const candidate of candidates.values()) {
    if (!candidate) continue
    let title = candidate.title
    if (!title) {
      if (
        !classify ||
        mapCount >= MAX_MAPS ||
        decisions >= MAX_DECISIONS ||
        candidate.position === undefined
      )
        continue
      const position = textLength ? candidate.position / textLength : 0
      if (position > EDGE && position < 1 - EDGE) continue
      decisions++
      const probability = await classify(await candidate.read())
      if (probability < MAP_THRESHOLD) continue
      title =
        candidate.caption && /\p{L}/u.test(candidate.caption)
          ? candidate.caption
          : "Map"
      mapCount++
    }
    maps.push({ ...candidate, title })
  }
  return maps
}
