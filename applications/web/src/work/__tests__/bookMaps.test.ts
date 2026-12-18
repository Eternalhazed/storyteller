import assert from "node:assert/strict"
import { createWriteStream } from "node:fs"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pipeline } from "node:stream/promises"

import sharp from "sharp"
import { it, vi } from "vitest"
import { ZipFile } from "yazl"

import { DECIDER_MODELS } from "@/decider/client"
import { BookMapsSchemaV2 } from "@/schemas/v2/bookMaps"
import { entrySizes, openBook } from "@/work/bookMaps/archive"
import { mapProbability } from "@/work/bookMaps/classifier"
import { discoverMaps } from "@/work/bookMaps/discovery"
import { generateBookMaps } from "@/work/bookMaps/generate"
import { enhanceMap, originalImage } from "@/work/bookMaps/images"

async function fixture(body: string, names: string[], epub2 = false) {
  const directory = await mkdtemp(join(tmpdir(), "book-maps-"))
  const epubPath = join(directory, "book.epub")
  const zip = new ZipFile()
  const finished = pipeline(zip.outputStream, createWriteStream(epubPath))
  const picture = await sharp({
    create: { width: 300, height: 160, channels: 3, background: "white" },
  })
    .jpeg()
    .toBuffer()
  zip.addBuffer(Buffer.from("application/epub+zip"), "mimetype", {
    compress: false,
  })
  zip.addBuffer(
    Buffer.from(
      `<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    ),
    "META-INF/container.xml",
  )
  const items = names.map((name, i) => {
    zip.addBuffer(picture, `OPS/img/${name}.jpg`)
    return `<item id="${name === "byId" ? "map-1" : `id${i}`}" href="img/${encodeURIComponent(name)}.jpg" media-type="image/jpeg" ${name === "front" ? 'properties="cover-image"' : ""}/>`
  })
  const toc = epub2
    ? '<item id="toc" href="toc.ncx" media-type="application/x-dtbncx+xml"/>'
    : '<item id="toc" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
  zip.addBuffer(
    Buffer.from(
      `<package version="${epub2 ? "2.0" : "3.0"}" xmlns="http://www.idpf.org/2007/opf"><metadata><meta name="cover" content="id0"/></metadata><manifest>${items.join("")}${toc}<item id="page" href="text/page.xhtml" media-type="application/xhtml+xml"/><item id="svg" href="page.svg" media-type="image/svg+xml"/></manifest><spine toc="toc"><itemref idref="page"/></spine></package>`,
    ),
    "OPS/content.opf",
  )
  zip.addBuffer(
    Buffer.from(
      `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="text/page.xhtml#lagoon">Map of the Lagoon</a></li></ol></nav></body></html>`,
    ),
    "OPS/nav.xhtml",
  )
  zip.addBuffer(
    Buffer.from(
      '<ncx><navMap><navPoint><navLabel><text>Map of the Valley</text></navLabel><content src="text/page.xhtml#lagoon"/></navPoint></navMap></ncx>',
    ),
    "OPS/toc.ncx",
  )
  zip.addBuffer(
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="img/river.jpg"/></svg>',
    ),
    "OPS/page.svg",
  )
  zip.addBuffer(
    Buffer.from(
      `<html xmlns="http://www.w3.org/1999/xhtml"><body>${body}</body></html>`,
    ),
    "OPS/text/page.xhtml",
  )
  zip.end()
  await finished
  return {
    directory,
    epubPath,
    picture,
    async [Symbol.asyncDispose]() {
      await rm(directory, { recursive: true, force: true })
    },
  }
}

it("promotes later labels without disturbing first appearance and classifies only unlabeled pictures", async () => {
  await using book = await fixture(
    `
    <div><img src="../img/first.jpg"/></div>
    <div><img src="../img/d.jpg" alt="Map of the   North"/></div>
    <figure><img src="../img/a.jpg" alt="The archipelago"/><figcaption>Map of the coast</figcaption></figure>
    <div id="lagoon"><img src="../img/b.jpg"/></div>
    <h2>Maps: the borderlands</h2><div><img src="../img/c.jpg"/></div>
    <div><img src="../img/first.jpg" title="Battlemap 1"/></div>
    <div><object data="../page.svg" aria-label="Map of rivers"/></div>
    <div><img src="../img/unknown.jpg" alt="The last island"/></div>
    <div><img src="../img/numbers.jpg" alt="123"/></div>
    <div><img src="../img/art.jpg"/></div>
    <div><img src="../img/mind.jpg" alt="Due diligence drawn as a mind map"/></div>
    <div><img src="../img/jacket.jpg" alt="Map of the jacket"/><img src="../img/front.jpg" alt="Map of the front"/></div>`,
    [
      "jacket",
      "front",
      "a",
      "b",
      "c",
      "d",
      "first",
      "river",
      "unknown",
      "numbers",
      "art",
      "mind",
      "Map_of_Wales",
      "byId",
      "logo",
      "ornament",
      "cover",
      "roadmap",
    ],
  )
  using epub = await openBook(book.epubPath)
  let calls = 0
  const maps = await discoverMaps(
    epub,
    await entrySizes(book.epubPath),
    (image) => {
      assert.deepEqual(Buffer.from(image), book.picture)
      return Promise.resolve(++calls <= 2 ? 0.5 : 0.49)
    },
  )
  // The mind map is unlabeled, so the decider sees and rejects it.
  assert.equal(calls, 4)
  assert.deepEqual(
    maps.map((map) => [map.path, map.title]),
    [
      ["OPS/img/first.jpg", "Battlemap 1"],
      ["OPS/img/d.jpg", "Map of the North"],
      ["OPS/img/a.jpg", "The archipelago"],
      ["OPS/img/b.jpg", "Map of the Lagoon"],
      ["OPS/img/c.jpg", "Maps: the borderlands"],
      ["OPS/img/river.jpg", "Map of rivers"],
      ["OPS/img/unknown.jpg", "The last island"],
      ["OPS/img/numbers.jpg", "Map"],
      ["OPS/img/Map_of_Wales.jpg", "Map of Wales"],
      ["OPS/img/byId.jpg", "Map"],
    ],
  )
})

it("resolves EPUB 2 NCX anchors, sibling captions, labelled SVG and safe relative paths", async () => {
  await using book = await fixture(
    `
    <div id="lagoon"><img src="../img/one.jpg"/></div>
    <section><p>Map 2</p><img src="../img/two.jpg"/></section>
    <svg><title>Map of the plains</title><image href="../img/three.jpg"/></svg>
    <div><span id="label">Map 4</span><img aria-labelledby="label" src="../img/a%20b+.jpg"/></div>
    <img src="../../../OPS/img/bad.jpg" alt="Map: escape"/>
    <img src="https://example.org/img/bad.jpg" alt="Map: remote"/>
    <div xml:base="foo/"><img src="../img/bad.jpg" alt="Map: wrong base"/></div>
    <div class="logo"><img src="../img/bad.jpg" alt="Map: logo"/></div>`,
    ["jacket", "one", "two", "three", "a b+", "bad"],
    true,
  )
  using epub = await openBook(book.epubPath)
  const maps = await discoverMaps(epub, await entrySizes(book.epubPath), () =>
    Promise.resolve(0),
  )
  assert.deepEqual(
    maps.map((map) => map.title),
    ["Map of the Valley", "Map 2", "Map of the plains", "Map 4"],
  )
})

it("asks only for images in the first or last 2% of text; labels still count in the middle", async () => {
  await using book = await fixture(
    `<p>ab</p><img src="../img/first.jpg"/><p>${"b".repeat(48)}</p><img src="../img/middle.jpg"/><div><img alt="Map of the island" src="../img/central.jpg"/></div><p>${"c".repeat(48)}</p><img src="../img/last.jpg"/><p>de</p>`,
    ["jacket", "first", "middle", "central", "last", "unreferenced"],
  )
  using epub = await openBook(book.epubPath)
  const maps = await discoverMaps(epub, await entrySizes(book.epubPath), () =>
    Promise.resolve(1),
  )
  assert.deepEqual(
    maps.map((map) => map.path),
    ["OPS/img/first.jpg", "OPS/img/central.jpg", "OPS/img/last.jpg"],
  )
})

it("caps decisions even in a heavily illustrated preface", async () => {
  const images = Array.from({ length: 24 }, (_, i) => `plate${i}`)
  await using book = await fixture(
    images.map((name) => `<img src="../img/${name}.jpg"/>`).join("") +
      "<p>Body text</p>",
    ["jacket", ...images],
  )
  using epub = await openBook(book.epubPath)
  let calls = 0
  await discoverMaps(epub, await entrySizes(book.epubPath), () => {
    calls++
    return Promise.resolve(0)
  })
  assert.equal(calls, 12)
})

it("sends a bounded white JPEG to Decisions, backs off and validates the response", async () => {
  const image = await sharp({
    create: { width: 1600, height: 800, channels: 4, background: "#00000000" },
  })
    .png()
    .toBuffer()
  const starts: number[] = []
  const provider = vi.fn<typeof fetch>().mockImplementation(() => {
    starts.push(Date.now())
    if (starts.length < 3)
      return Promise.resolve(
        new Response(null, { status: starts.length === 1 ? 429 : 503 }),
      )
    return Promise.resolve(
      Response.json({ answers: { map: { type: "noul", noul: 0.62 } } }),
    )
  })
  vi.stubGlobal("fetch", provider)
  vi.useFakeTimers({ toFake: ["setTimeout", "Date"] })
  try {
    const response = mapProbability(image, "synthetic")
    await vi.waitFor(() => {
      assert.equal(starts.length, 1)
    })
    await vi.advanceTimersByTimeAsync(4000)
    await vi.advanceTimersByTimeAsync(8000)
    assert.deepEqual(await response, {
      model: DECIDER_MODELS[0],
      probability: 0.62,
    })
    assert.ok(
      starts[1]! - starts[0]! >= 4000 && starts[2]! - starts[1]! >= 8000,
    )
    const [endpoint, opts] = provider.mock.calls[0]!
    assert.equal(endpoint, "https://openrouter.ai/api/v1/decisions")
    assert.equal(
      new Headers(opts?.headers).get("Authorization"),
      "Bearer synthetic",
    )
    assert.ok(typeof opts?.body === "string")
    const body = JSON.parse(opts.body) as {
      model: string
      state: [{ image_url: { url: string } }]
      questions: { map: { type: string } }
    }
    assert.equal(body.model, DECIDER_MODELS[0])
    assert.equal(body.questions.map.type, "noul")
    const url = body.state[0].image_url.url
    assert.match(url, /^data:image\/jpeg;base64,/)
    const { data, info } = await sharp(
      Buffer.from(url.split(",")[1]!, "base64"),
    )
      .raw()
      .toBuffer({ resolveWithObject: true })
    assert.deepEqual([info.width, info.height, data[0]], [768, 384, 255])
  } finally {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it("falls back only for the affected image, stamps the paid model and never publishes after both endpoints refuse", async () => {
  await using book = await fixture(
    '<img src="../img/a.jpg"/><img src="../img/b.jpg"/>',
    ["jacket", "a", "b"],
  )
  await using failed = await fixture('<img src="../img/a.jpg"/>', [
    "jacket",
    "a",
  ])
  const models: string[] = []
  const provider = vi.fn<typeof fetch>().mockImplementation((_, opts) => {
    assert.ok(typeof opts?.body === "string")
    const body = JSON.parse(opts.body) as { model: string }
    models.push(body.model)
    return Promise.resolve(
      models.length === 1 || models.length >= 4
        ? new Response(null, { status: 404 })
        : Response.json({ answers: { map: { type: "noul", noul: 0.1 } } }),
    )
  })
  vi.stubGlobal("fetch", provider)
  const clock = vi.spyOn(Date, "now")
  let now = Date.now() + 60_000
  clock.mockImplementation(() => (now += 5000))
  try {
    await generateBookMaps({ ...book, key: "synthetic" })
    const manifest = BookMapsSchemaV2.parse(
      JSON.parse(await readFile(join(book.directory, "maps.json"), "utf8")),
    )
    assert.equal(manifest.generator.decider, DECIDER_MODELS[1])
    assert.deepEqual(models, [
      DECIDER_MODELS[0],
      DECIDER_MODELS[1],
      DECIDER_MODELS[0],
    ])
    await assert.rejects(
      generateBookMaps({ ...failed, key: "synthetic" }),
      /decider unavailable/,
    )
    assert.deepEqual(models.slice(3), DECIDER_MODELS)
    await assert.rejects(readFile(join(failed.directory, "maps.json")), {
      code: "ENOENT",
    })
  } finally {
    clock.mockRestore()
    vi.unstubAllGlobals()
  }
})

it("publishes a byte-identical original and enhanced JPEG, and records an empty result", async () => {
  await using book = await fixture(
    '<img src="../img/island.jpg" alt="Map of the Islands"/>',
    ["jacket", "island"],
  )
  await generateBookMaps({ ...book, key: null })
  const manifest = BookMapsSchemaV2.parse(
    JSON.parse(await readFile(join(book.directory, "maps.json"), "utf8")),
  )
  assert.equal(manifest.generator.decider, null)
  assert.deepEqual(manifest.maps, [
    {
      id: "1",
      title: "Map of the Islands",
      width: 300,
      height: 160,
      original: "1-original.jpg",
      enhanced: "1-enhanced.jpg",
    },
  ])
  assert.deepEqual(
    await readFile(join(book.directory, "1-original.jpg")),
    book.picture,
  )
  const { width, height, format } = await sharp(
    join(book.directory, "1-enhanced.jpg"),
  ).metadata()
  assert.deepEqual([width, height, format], [900, 480, "jpeg"])
  await using empty = await fixture("", ["jacket"])
  await generateBookMaps({ ...empty, key: null })
  assert.deepEqual(
    BookMapsSchemaV2.parse(
      JSON.parse(await readFile(join(empty.directory, "maps.json"), "utf8")),
    ).maps,
    [],
  )
})

it("honors both preview limits for originals, 2x and contrast-only enhancement", async () => {
  for (const [width, height, expected] of [
    [1400, 128, 2800],
    [4500, 450, 4096],
    [3000, 3000, 2828],
  ] as const) {
    const image = await sharp({
      create: { width, height, channels: 3, background: "#637382" },
    })
      .jpeg()
      .toBuffer()
    const original = await originalImage(image, {
      width,
      height,
      format: "jpeg",
    })
    assert.equal(original.extension, width === 1400 ? "jpg" : "png")
    assert.ok(original.width * original.height <= 8_000_000)
    const result = await sharp(await enhanceMap(original.bytes)).metadata()
    assert.equal(result.width, expected)
  }
})
