package expo.modules.readium

import android.content.Context
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Log
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import org.jsoup.Jsoup
import org.jsoup.nodes.Document
import org.jsoup.nodes.Element
import org.jsoup.parser.Parser
import org.readium.r2.shared.publication.Link
import org.readium.r2.shared.publication.Publication
import java.io.File
import java.io.IOException

internal data class BookMap(val file: File, val title: String, val width: Int, val height: Int)

internal suspend fun findBookMaps(publication: Publication, root: File, context: Context): List<BookMap> =
    MapScanner(root, context).find(publication)

// Tuned on public-domain maps and a few thousand real book illustrations: precision
// first, because a wrong guess puts a Maps button in a book that has none.
private const val MAP_THRESHOLD = 0.8f
// shortcut: verdicts aren't persisted, so a cold open re-checks up to 48 images
// (roughly 2-3 s in the background); cache per edition if illustrated books feel slow.
private const val CLASSIFY_FRONT = 40
private const val CLASSIFY_BACK = 8

private val mapWord = Regex("""(?<!\p{L})(?:world|city|town|battle)?maps?(?!\p{L})""", RegexOption.IGNORE_CASE)
private val excluded = Regex(
    """(?<!\p{L})(?:(?:front|back|book)?cover(?:image)?|logo|icon|thumb(?:nail)?|ornament|decor(?:ation|ative)?|divider|separator|flourish|border|bullet|spacer|(?:bit|road|site)map)s?(?!\p{L})""",
    RegexOption.IGNORE_CASE,
)
private val imageTag = Regex("""<(?:[\w.-]+:)?(?:img|image|object)\b""", RegexOption.IGNORE_CASE)
private val spaces = Regex("""\s+""")
private val mapCaption = Regex("""^maps?(?:\s+of\b|\s*\d|\s*[:.-]|$)""", RegexOption.IGNORE_CASE)
private val raster = setOf("jpg", "jpeg", "jpe", "png", "webp", "bmp", "gif")
private val markup = setOf("xhtml", "html", "htm", "svg")

private fun String.isMap() = mapWord.containsMatchIn(this) && !excluded.containsMatchIn(this)
private fun String.label() = take(160).replace(spaces, " ").trim()

private fun Element.caption(): String? {
    if (className().contains("caption", true) || normalName() == "figcaption") return text()
    if (normalName() != "p") return null
    return text().takeIf { it.length <= 120 && mapCaption.containsMatchIn(it) }
}

private class Candidate(val width: Int, val height: Int, val caption: String?)

private class MapScanner(private val root: File, private val context: Context) {
    private val prefix = root.path + File.separator
    private val maps = linkedMapOf<File, BookMap>()
    private val covers = mutableSetOf<File>()
    private val titles = mutableMapOf<File, String>()
    private val anchors = mutableMapOf<File, MutableMap<String, String>>()
    private var tocLeft = 4096
    private var bytesLeft = 48L * 1024 * 1024
    private var imagesLeft = 4096
    private val sizes = mutableMapOf<File, Pair<Int, Int>?>()
    private val order = mutableMapOf<File, Int>()
    // Images with no map wording anywhere; the classifier decides these last.
    private val unlabeled = linkedMapOf<File, Candidate>()

    // Resolve relative to the referring document, decoding once (a literal '+' is not a space).
    private fun local(parent: File, href: String): File? {
        if (href.length !in 1..4096) return null
        val path = Uri.decode(href.substringBefore('#').substringBefore('?').trim()).orEmpty()
        if (path.isBlank() || path.startsWith('/') || path.any { it == ':' || it == '\\' || it.isISOControl() }) return null
        return try {
            File(parent, path).canonicalFile.takeIf { it.path.startsWith(prefix) && it.isFile }
        } catch (_: IOException) {
            null
        }
    }

    private fun document(file: File, requireImage: Boolean): Document? {
        val size = file.length()
        if (size !in 1..minOf(bytesLeft, 2L * 1024 * 1024)) return null
        bytesLeft -= size
        val text = try {
            file.readText()
        } catch (_: IOException) {
            return null
        }
        // Most chapters (especially synchronized ones with thousands of spans) need no DOM.
        if (requireImage && !imageTag.containsMatchIn(text)) return null
        return Jsoup.parse(text, "", Parser.xmlParser())
    }

    // Readium's links retain the resolved href but not the OPF item ID, sometimes the only clue.
    private fun indexPackage() {
        val container = local(root, "META-INF/container.xml") ?: return
        val path = document(container, false)?.selectFirst("*|rootfile[full-path]")?.attr("full-path") ?: return
        val opf = local(root, path) ?: return
        val doc = document(opf, false) ?: return
        val coverId = doc.selectFirst("*|meta[name=cover]")?.attr("content").orEmpty()
        for (item in doc.select("*|item[href]").asSequence().take(8192)) {
            val id = item.id()
            val cover = (coverId.isNotEmpty() && id == coverId) || item.attr("properties").contains("cover-image")
            if (!cover && !id.isMap()) continue
            val file = local(opf.parentFile ?: root, item.attr("href")) ?: continue
            if (cover) covers.add(file) else titles[file] = "Map"
        }
    }

    private fun indexContents(links: List<Link>, depth: Int = 0) {
        if (depth > 24) return
        for (link in links) {
            if (tocLeft-- <= 0) return
            indexContents(link.children, depth + 1)
            val title = link.title?.label()?.takeIf { it.isMap() } ?: continue
            val href = link.href.toString()
            val file = local(root, href) ?: continue
            val fragment = Uri.decode(href.substringAfter('#', "")).orEmpty()
            if (fragment.isEmpty()) titles[file] = title
            else anchors.getOrPut(file) { mutableMapOf() }[fragment] = title
        }
    }

    suspend fun find(publication: Publication): List<BookMap> {
        indexPackage()
        indexContents(publication.tableOfContents)
        val assets = linkedSetOf<File>()
        for (link in publication.readingOrder.asSequence().take(2048) + publication.resources.asSequence().take(8192)) {
            currentCoroutineContext().ensureActive()
            val href = link.href.toString()
            val ext = href.substringBefore('#').substringBefore('?').substringAfterLast('.').lowercase()
            if (ext !in markup && ext !in raster && link.mediaType?.isHtml != true) continue
            val file = local(root, href) ?: continue
            if ("cover" in link.rels) covers.add(file)
            link.title?.label()?.takeIf { it.isMap() }?.let { titles[file] = it }
            assets.add(file)
        }
        // A cover-only novel needs no chapter reads.
        if (assets.none { it !in covers && it.extension.lowercase() in raster }) return emptyList()
        for (file in assets) {
            currentCoroutineContext().ensureActive()
            if (maps.size >= 64) break
            if (file in covers || excluded.containsMatchIn(file.nameWithoutExtension)) continue
            if (file.extension.lowercase() in raster) offer(file, null)
            else scan(file, null)
        }
        classifyUnlabeled()
        return maps.values.sortedBy { order[it.file] }
    }

    private suspend fun classifyUnlabeled() {
        val candidates = unlabeled.keys.toList()
        if (candidates.isEmpty() || maps.size >= 64) return
        // Maps sit in front matter or appendices; keep both ends of a heavily illustrated book.
        val picked = if (candidates.size <= CLASSIFY_FRONT + CLASSIFY_BACK) candidates
        else candidates.take(CLASSIFY_FRONT) + candidates.takeLast(CLASSIFY_BACK)
        val classifier = try {
            MapClassifier(context)
        } catch (e: Exception) {
            Log.w("BookMaps", "Map classifier unavailable; using labelled maps only", e)
            return
        }
        classifier.use {
            for (file in picked) {
                currentCoroutineContext().ensureActive()
                if (maps.size >= 64) return
                val candidate = unlabeled.getValue(file)
                val probability = try {
                    classifier.mapProbability(file, candidate.width, candidate.height)
                } catch (e: Exception) {
                    null
                } ?: continue
                if (probability < MAP_THRESHOLD) continue
                val title = candidate.caption?.takeIf { caption -> caption.any(Char::isLetter) } ?: "Map"
                maps[file] = BookMap(file, title, candidate.width, candidate.height)
            }
        }
    }

    private fun hint(file: File): String? = titles[file] ?: when {
        file.nameWithoutExtension.isMap() -> file.nameWithoutExtension.replace('_', ' ').label()
        file.parentFile != root && file.parentFile?.name?.isMap() == true -> "Map"
        else -> null
    }

    private suspend fun scan(file: File, inherited: String?) {
        if (imagesLeft <= 0) return
        val doc = document(file, true) ?: return
        if (doc.selectFirst("*|base[href]") != null) return
        val page = inherited ?: hint(file) ?: doc.selectFirst("head > title")?.text()?.label()
            ?.takeIf { mapCaption.containsMatchIn(it) && it.isMap() }
        val marks = anchors[file]
        var section: String? = null
        var heading: String? = null
        val selector = "h1,h2,h3,h4,h5,h6,*|img,*|image,*|object" + if (marks == null) "" else ",[id]"
        for (node in doc.select(selector)) {
            currentCoroutineContext().ensureActive()
            if (maps.size >= 64 || imagesLeft <= 0) return
            marks?.get(node.id())?.let { section = it }
            val ref = when (node.normalName().substringAfter(':')) {
                "img" -> node.attr("src")
                "image" -> node.attr("href").ifBlank { node.attr("xlink:href") }
                "object" -> node.attr("data")
                "h1", "h2", "h3", "h4", "h5", "h6" -> {
                    heading = node.text().label().takeIf { it.isMap() }
                    continue
                }
                else -> continue
            }
            imagesLeft--
            val target = local(file.parentFile ?: root, ref) ?: continue
            if (target in covers || excluded.containsMatchIn(target.nameWithoutExtension)) continue
            val ext = target.extension.lowercase()
            if (ext !in raster && (ext != "svg" || file.extension.equals("svg", true))) continue
            val svg = node.closest("*|svg")
            val figure = node.closest("figure")
            val parent = svg ?: node.parent() ?: node
            val wrappers = listOfNotNull(node, parent, figure)
            if (node.closest("[xml:base]") != null || wrappers.any {
                excluded.containsMatchIn(it.id()) || excluded.containsMatchIn(it.className())
            }) continue
            val labels = listOfNotNull(
                node.attr("alt"), node.attr("aria-label"), node.attr("title"),
                node.attr("aria-labelledby").takeIf { it.isNotBlank() }?.let { doc.getElementById(it)?.text() },
                svg?.attr("aria-label"), svg?.selectFirst("*|title")?.text(), svg?.selectFirst("*|desc")?.text(),
                figure?.attr("aria-label"), figure?.selectFirst("figcaption")?.text(),
                node.nextElementSibling()?.caption(), parent.nextElementSibling()?.caption(),
                node.previousElementSibling()?.caption(), parent.previousElementSibling()?.caption(),
            ).mapNotNull { it.label().ifEmpty { null } }
            if (labels.any { excluded.containsMatchIn(it) && !mapWord.containsMatchIn(it) }) continue
            val clue = labels.firstOrNull { it.isMap() && it.length > 4 } ?: section ?: heading ?: page
                ?: hint(target) ?: labels.firstOrNull { it.isMap() }
                ?: if (wrappers.any { it.id().isMap() || it.className().isMap() }) "Map" else null
            val title = clue?.let { labels.firstOrNull { !it.isMap() } ?: it }
            if (ext == "svg") scan(target, title) else offer(target, title, labels.firstOrNull())
            section = null
            heading = null
        }
    }

    // Probe headers only, never decode the pixels during discovery.
    private fun size(file: File): Pair<Int, Int>? {
        if (file in sizes) return sizes[file]
        if (sizes.size >= 512 || file.length() !in 1..32L * 1024 * 1024) return null
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        try {
            file.inputStream().use { BitmapFactory.decodeStream(it, null, bounds) }
        } catch (_: IOException) {
            return null.also { sizes[file] = null }
        }
        val fits = minOf(bounds.outWidth, bounds.outHeight) >= 128 && maxOf(bounds.outWidth, bounds.outHeight) in 256..32768
        return (if (fits) bounds.outWidth to bounds.outHeight else null).also { sizes[file] = it }
    }

    private fun offer(file: File, label: String?, caption: String? = null) {
        if (file in maps) return
        order.putIfAbsent(file, order.size)
        val (width, height) = size(file) ?: return
        val title = label ?: hint(file)
        if (title == null) {
            unlabeled.putIfAbsent(file, Candidate(width, height, caption))
            return
        }
        // A later caption or contents entry can still name an image seen unlabeled earlier.
        unlabeled.remove(file)
        maps[file] = BookMap(file, title, width, height)
    }
}
