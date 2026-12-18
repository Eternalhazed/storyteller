@file:OptIn(org.readium.r2.shared.InternalReadiumApi::class, org.readium.r2.shared.ExperimentalReadiumApi::class)

package expo.modules.readium

import java.lang.ref.WeakReference
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.jsoup.Jsoup
import org.jsoup.nodes.DataNode
import org.jsoup.nodes.Element
import org.jsoup.nodes.Node
import org.jsoup.nodes.TextNode
import org.jsoup.select.NodeVisitor
import org.readium.r2.shared.publication.Link
import org.readium.r2.shared.publication.Publication
import org.readium.r2.shared.util.Url
import org.readium.r2.shared.util.data.decodeString
import org.readium.r2.shared.util.data.readDecodeOrNull
import org.readium.r2.shared.util.fromEpubHref

/** Only used for incomplete navigation. Keep the compact results, never the chapter DOMs. */
internal object EpubContents {
    private val lock = Mutex()
    private var cachedBook = WeakReference<Publication>(null)
    private var cached = emptyList<Map<String, Any?>>()
    private val contents = Regex("(?:table of )?contents[:.]?", RegexOption.IGNORE_CASE)
    private val headingClass = Regex("(?:chapter|chap|part|section|book)[-_]?(?:head(?:ing)?|title|num(?:ber)?)|title|heading|chapter", RegexOption.IGNORE_CASE)
    private val ignored = setOf("script", "style", "nav", "template")
    private val headingTags = setOf("h1", "h2", "h3", "h4", "h5", "h6")
    private val hiddenStyle = Regex("(?:display\\s*:\\s*none|visibility\\s*:\\s*hidden)\\b", RegexOption.IGNORE_CASE)

    suspend fun sections(bookUuid: String): List<Map<String, Any?>> = lock.withLock {
        val publication = BookService.getPublication(bookUuid) ?: error("Reader publication is unavailable")
        if (cachedBook.get() === publication) return@withLock cached
        val starts = mutableMapOf<String, OverlayPar>()
        for (clip in BookService.getOverlayClips(bookUuid)) starts.putIfAbsent(clip.textResource, clip)
        val clips = starts.values.associateBy { Url.fromEpubHref(it.textResource)?.normalize() }
        val links = mutableMapOf<Url, MutableMap<String, String>>()
        val anchors = mutableMapOf<Url, MutableSet<String>>()
        fun collect(items: List<Link>) {
            for (item in items) {
                val url = item.url()
                url.fragment?.let { anchors.getOrPut(url.removeFragment().normalize()) { mutableSetOf() }.add(it) }
                if (item.children.isNotEmpty()) collect(item.children)
            }
        }
        collect(publication.tableOfContents)
        val sections = publication.readingOrder.map { link ->
            currentCoroutineContext().ensureActive()
            val url = link.url().removeFragment().normalize()
            val clip = clips[url]
            val section = mutableMapOf<String, Any?>(
                "href" to url.toString(), "type" to link.mediaType?.toString(), "title" to link.title,
                "audioHref" to clip?.audioResource, "audioStart" to clip?.start,
            )
            if (link.mediaType?.isHtml == true) {
                val resource = publication.get(link)
                val html = try {
                    resource?.readDecodeOrNull { it.decodeString() }
                } finally {
                    resource?.close()
                }
                if (html == null) section["unavailable"] = true
                else extract(html, url, links, anchors[url].orEmpty(), section)
            }
            section
        }
        cachedBook = WeakReference(publication)
        cached = sections
        sections
    }

    private fun extract(
        html: String,
        url: Url,
        links: MutableMap<Url, MutableMap<String, String>>,
        requested: Set<String>,
        section: MutableMap<String, Any?>,
    ) {
        val doc = Jsoup.parse(html)
        val body = doc.body()
        val printed = body.selectFirst("[role=doc-toc]") ?: body.select("nav").firstOrNull {
            "toc" in it.attr("epub:type").split(" ")
        }
            ?: body.takeIf {
                contents.matches(doc.title()) || contents.matches(body.selectFirst("h1,h2,h3,p")?.text().orEmpty()) ||
                    url.toString().substringAfterLast('/').substringBefore('.').lowercase() in setOf("toc", "contents")
            }
        if (printed != null) {
            // Resolve only to spine items we actually encounter, and check fragment IDs in the target DOM.
            for (anchor in printed.select("a[href]")) {
                val title = anchor.text().takeIf { it.length in 1..180 } ?: continue
                val href = anchor.attr("href")
                val path = href.substringBefore('#')
                val target = if (path.isEmpty()) url else url.resolve(Url.fromEpubHref(path) ?: continue).normalize()
                val fragment = href.substringAfter('#', "")
                if (target != url || fragment.isNotEmpty()) {
                    links.getOrPut(target) { mutableMapOf() }.putIfAbsent(fragment, title)
                }
            }
            val lines = printed.select("p,li,tr,div").filter { it.children().none { child -> child.isBlock } }
            section["printed"] = (if (lines.isEmpty()) printed.wholeText().lines() else lines.flatMap {
                if (it.selectFirst("br") == null) listOf(it.text()) else it.wholeText().lines()
            }).map { it.trim() }.filter { it.length in 1..180 }
        }
        val labels = links[url]
        section["linkedTitle"] = labels?.get("")
        val headings = mutableListOf<Map<String, Any?>>()
        val anchors = mutableMapOf<String, Int>()
        var offset = 0
        var excluded = 0
        var leading = 0
        fun Element.hidden() = this === printed || normalName() in ignored || hasAttr("hidden") ||
            attr("aria-hidden") == "true" || (hasAttr("style") && hiddenStyle.containsMatchIn(attr("style")))
        // Match the reader's non-whitespace text coordinate when a heading has no id.
        body.traverse(object : NodeVisitor {
            override fun head(node: Node, depth: Int) {
                when (node) {
                    is TextNode -> offset += node.wholeText.count { !it.isWhitespace() && it != '\ufeff' }
                    is DataNode -> offset += node.wholeData.count { !it.isWhitespace() && it != '\ufeff' }
                    is Element -> {
                        val id = node.id().ifEmpty { node.attr("name") }
                        if (id in requested) anchors.putIfAbsent(id, offset)
                        if (node.hidden()) excluded++
                        if (excluded != 0) return
                        val tag = node.normalName()
                        val label = if (id.isNotEmpty()) labels?.get(id) else null
                        val semantic = tag in headingTags || node.attr("role") == "heading" ||
                            ((tag == "p" || tag == "div") && node.classNames().any { headingClass.matches(it) })
                        if (label == null && !semantic && (tag != "p" || leading++ >= 4)) return
                        val title = label ?: node.text()
                        if (title.length !in 1..180) return
                        val anchor = id.ifEmpty { if (semantic) node.selectFirst("[id]")?.id().orEmpty() else "" }
                        headings.add(mapOf(
                            "title" to title, "fragment" to anchor.ifEmpty { null }, "textStart" to offset,
                            "candidate" to (!semantic && label == null),
                        ))
                    }
                }
            }

            override fun tail(node: Node, depth: Int) {
                if (node is Element && node.hidden()) excluded--
            }
        })
        section["headings"] = headings
        if (requested.isNotEmpty()) section["anchors"] = anchors
    }
}
