@file:OptIn(org.readium.r2.shared.InternalReadiumApi::class, org.readium.r2.shared.ExperimentalReadiumApi::class)

package expo.modules.readium

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import org.jsoup.Jsoup
import org.jsoup.nodes.DataNode
import org.jsoup.nodes.Element
import org.jsoup.nodes.Node
import org.jsoup.nodes.TextNode
import org.jsoup.select.NodeVisitor
import org.readium.r2.shared.extensions.toMap
import org.readium.r2.shared.publication.Link
import org.readium.r2.shared.publication.Locator
import org.readium.r2.shared.publication.epub.EpubLayout
import org.readium.r2.shared.publication.presentation.presentation
import org.readium.r2.shared.util.data.decodeString
import org.readium.r2.shared.util.data.readDecodeOrNull
import org.readium.r2.shared.util.mediatype.MediaType
import java.text.Normalizer
import java.util.Locale

/** Search the same local publication the navigator is displaying. No WebView or network. */
internal object EpubSearch {
    private const val PAGE_SIZE = 100
    private const val CONTEXT = 64
    private val ignored = setOf("script", "style", "noscript", "template", "svg", "rt", "rp")
    private val hiddenStyle = Regex(
        "(?:^|;)\\s*(?:display\\s*:\\s*none|visibility\\s*:\\s*hidden)\\b",
        RegexOption.IGNORE_CASE,
    )

    // Match JavaScript's \s used by EpubView's DOM Range viewport measurements.
    private fun Char.isDomSpace(): Boolean = this in '\t'..'\r' || this == ' ' ||
        this == '\u00a0' || this == '\u1680' || this in '\u2000'..'\u200a' ||
        this == '\u2028' || this == '\u2029' || this == '\u202f' || this == '\u205f' ||
        this == '\u3000' || this == '\ufeff'

    private data class ResourceText(
        val text: String,
        // offset[i] is the count of non-whitespace DOM UTF-16 units before text[i].
        val offset: IntArray,
        val length: Int,
        val anchors: Map<String, Int>,
    )

    private fun extract(html: String): ResourceText {
        val text = StringBuilder()
        val offsets = IntArray(html.length + 1)
        var coordinate = 0
        var excluded = 0
        val anchors = mutableMapOf<String, Int>()
        fun separator() {
            if (text.isNotEmpty() && !text.last().isDomSpace()) {
                offsets[text.length] = coordinate
                text.append(' ')
            }
        }
        fun Element.hidden() = normalName() in ignored || hasAttr("hidden") ||
            hiddenStyle.containsMatchIn(attr("style"))
        Jsoup.parse(html).body().traverse(object : NodeVisitor {
            override fun head(node: Node, depth: Int) {
                when (node) {
                    is Element -> {
                        val id = node.id().ifEmpty { node.attr("name") }
                        if (id.isNotEmpty()) anchors.putIfAbsent(id, coordinate)
                        if (node.hidden()) excluded++
                        if (node.isBlock || node.normalName() == "br") separator()
                    }
                    is TextNode -> {
                        for (char in node.wholeText) {
                            if (excluded == 0) {
                                offsets[text.length] = coordinate
                                text.append(char)
                            }
                            if (!char.isDomSpace()) coordinate++
                        }
                    }
                    is DataNode -> coordinate += node.wholeData.count { !it.isDomSpace() }
                }
            }

            override fun tail(node: Node, depth: Int) {
                if (node !is Element) return
                if (node.hidden()) excluded--
                if (node.isBlock) separator()
            }
        })
        offsets[text.length] = coordinate
        return ResourceText(text.toString(), offsets, coordinate, anchors)
    }

    private data class Normalized(val value: String, val original: IntArray)

    private fun normalize(text: String): Normalized {
        val output = StringBuilder(text.length)
        val positions = IntArray(text.length)
        var index = 0
        while (index < text.length) {
            val point = text.codePointAt(index)
            val size = Character.charCount(point)
            val first = when (point) {
                in 65..90 -> point + 32
                in 0..127 -> point
                else -> {
                    val letter = text.substring(index, index + size).lowercase(Locale.ROOT)
                    val decomposed = Normalizer.normalize(letter, Normalizer.Form.NFD)
                    val base = decomposed.codePointAt(0)
                    // Diacritics can be ignored; multi-letter decompositions such
                    // as Hangul syllables must keep their original character.
                    if (decomposed.substring(Character.charCount(base)).all {
                        Character.getType(it) == Character.NON_SPACING_MARK.toInt()
                    }) base else letter.codePointAt(0)
                }
            }
            when {
                Character.isLetterOrDigit(first) -> {
                    // Keep source UTF-16 widths so supplementary letters map correctly.
                    val written = Character.charCount(first)
                    repeat(written) { positions[output.length + it] = index }
                    output.appendCodePoint(first)
                }
                Character.getType(point) == Character.NON_SPACING_MARK.toInt() ||
                    point == 0x27 || point == 0x2018 || point == 0x2019 || point == 0x02bc ||
                    point == 0xad -> Unit
                output.isNotEmpty() && output.last() != ' ' -> {
                    positions[output.length] = index
                    output.append(' ')
                }
            }
            index += size
        }
        return Normalized(output.toString().trimEnd(), positions)
    }

    private val whitespace = Regex("[\\s\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]+")
    private fun compact(text: String) = text.replace(whitespace, " ")

    private fun boundaryOffset(text: ResourceText, locator: Locator, fixed: Boolean): Int? {
        val locations = locator.locations
        val anchor = locations.fragments.firstOrNull() ?: locator.href.fragment
        // An audio fragment denotes the beginning of the active sentence. A
        // viewport measured by Android includes its exact visible end instead.
        val declaredLength = (locations.otherLocations["textLength"] as? Number)?.toInt()
        val measured = (locations.otherLocations["textEnd"] as? Number)?.toInt()
            ?: (locations.otherLocations["textStart"] as? Number)?.toInt()
        if (declaredLength == text.length && measured != null && measured in 0..text.length) return measured
        if (anchor != null) return text.anchors[anchor]
        // A fixed layout spine item is an entire page on screen. A reflowable
        // progression is layout-dependent and cannot authorize a text prefix.
        return if (fixed) text.length else null
    }

    suspend fun search(
        bookUuid: String,
        query: String,
        scope: String,
        boundary: Locator?,
        chapter: Locator?,
        continuation: Map<String, Int>?,
    ): Map<String, Any?> {
        val hits = ArrayList<Map<String, Any>>(PAGE_SIZE)
        var positionLimited = false
        fun page(next: Map<String, Int>? = null): Map<String, Any?> =
            mapOf("hits" to hits, "next" to next, "positionLimited" to positionLimited)
        val needle = normalize(query.trim()).value
        if (needle.isEmpty()) return page()
        val publication = BookService.getPublication(bookUuid) ?: error("Reader publication is unavailable")
        val spine = publication.readingOrder
        fun resourceIndex(locator: Locator?): Int = if (locator == null) -1 else spine.indexOfFirst {
            it.url().removeFragment().isEquivalent(locator.href.removeFragment())
        }
        val entire = scope == "entire"
        val end = if (entire) spine.lastIndex else resourceIndex(boundary)
        val first = if (scope == "chapter") resourceIndex(chapter ?: boundary) else 0
        if (first < 0 || first > end) {
            positionLimited = end < 0
            return page()
        }
        val last = if (scope == "chapter") first else end
        val fixed = publication.metadata.presentation.layout == EpubLayout.FIXED
        fun flatten(links: List<Link>): Sequence<Link> = sequence {
            for (link in links) {
                yield(link)
                yieldAll(flatten(link.children))
            }
        }
        val toc = flatten(publication.tableOfContents).groupBy { it.url().removeFragment().normalize() }
        val startResource = continuation?.get("resource")?.coerceAtLeast(first) ?: first
        for (index in startResource..last) {
            currentCoroutineContext().ensureActive()
            val link = spine[index]
            if (link.mediaType?.isHtml != true) continue
            val resource = publication.get(link) ?: error("An EPUB chapter is unavailable")
            val html = resource.readDecodeOrNull { it.decodeString() } ?: error("An EPUB chapter could not be read")
            val text = extract(html)
            val savedCutoff = if (!entire && index == end && boundary != null) boundaryOffset(text, boundary, fixed) else text.length
            if (savedCutoff == null) positionLimited = true
            if (savedCutoff == null || savedCutoff == 0) continue
            val href = link.url().removeFragment()
            val tocEntries = toc[href.normalize()].orEmpty()
            val title = tocEntries.firstOrNull { it.url().fragment == null }?.title ?: link.title ?: "Section ${index + 1}"
            val chapterMarkers = tocEntries.mapNotNull { entry ->
                val url = entry.url()
                val mark = url.fragment ?: return@mapNotNull null
                val label = entry.title ?: return@mapNotNull null
                text.anchors[mark]?.let { Triple(it, mark, label) }
            }.sortedBy { it.first }
            val chapterStart: Int
            val cutoff: Int
            if (scope == "chapter" && chapterMarkers.isNotEmpty()) {
                val location = chapter ?: boundary
                val fragment = location?.locations?.fragments?.firstOrNull() ?: location?.href?.fragment
                val offset = fragment?.let { text.anchors[it] }
                    ?: (location?.locations?.otherLocations?.get("textStart") as? Number)?.toInt()
                    ?: 0
                chapterStart = chapterMarkers.lastOrNull { it.first <= offset }?.first ?: 0
                cutoff = minOf(savedCutoff, chapterMarkers.firstOrNull { it.first > offset }?.first ?: text.length)
            } else {
                chapterStart = 0
                cutoff = savedCutoff
            }
            if (chapterStart >= cutoff) continue
            val normalized = normalize(text.text)
            var cursor = if (index == startResource) continuation?.get("offset")?.coerceAtLeast(0) ?: 0 else 0
            while (cursor < normalized.value.length) {
                val match = normalized.value.indexOf(needle, cursor)
                if (match < 0) break
                val start = normalized.original[match]
                val lastChar = normalized.original[match + needle.length - 1]
                var finish = lastChar + Character.charCount(text.text.codePointAt(lastChar))
                while (finish < text.text.length && Character.getType(text.text[finish]) == Character.NON_SPACING_MARK.toInt()) finish++
                val matchStart = text.offset[start]
                val matchEnd = text.offset[finish]
                if (matchEnd > cutoff) break
                cursor = match + needle.length
                if (matchStart < chapterStart) continue
                if (hits.size == PAGE_SIZE) return page(mapOf("resource" to index, "offset" to match))
                val chapterMarker = chapterMarkers.lastOrNull { it.first <= matchStart }
                // Cut the suffix before building any UI text or locator context.
                val nextMarker = chapterMarkers.firstOrNull { it.first >= matchEnd }
                val snippetEnd = minOf(cutoff, nextMarker?.first ?: cutoff)
                var right = finish
                while (right < text.text.length && right - finish < CONTEXT && text.offset[right] < snippetEnd) right++
                if (text.text.getOrNull(right)?.isLowSurrogate() == true) right--
                var left = start
                while (left > 0 && start - left < CONTEXT && text.offset[left - 1] >= (chapterMarker?.first ?: chapterStart)) left--
                if (text.text.getOrNull(left)?.isLowSurrogate() == true) left++
                val before = compact(text.text.substring(left, start))
                val quote = compact(text.text.substring(start, finish))
                val after = compact(text.text.substring(finish, right))
                val locator = Locator(
                    href = href,
                    mediaType = link.mediaType ?: MediaType.XHTML,
                    title = chapterMarker?.third ?: title,
                    locations = Locator.Locations(otherLocations = mapOf(
                        "textStart" to matchStart,
                        "textLength" to text.length,
                        "searchMatchLength" to (matchEnd - matchStart),
                    )),
                    // Readium can't evaluate a range script for fixed pages,
                    // but can apply its own quote decoration to the page.
                    text = if (fixed) Locator.Text(highlight = quote, before = before, after = after) else Locator.Text(),
                )
                hits.add(mapOf(
                    "group" to "${href}#${chapterMarker?.second.orEmpty()}",
                    "locator" to locator.toJSON().toMap(),
                    "before" to before,
                    "match" to quote,
                    "after" to after,
                ))
            }
        }
        return page()
    }
}
