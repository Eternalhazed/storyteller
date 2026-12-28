@file:OptIn(ExperimentalReadiumApi::class, InternalReadiumApi::class)

package expo.modules.readium

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.SystemClock
import android.text.Html
import android.util.Base64
import android.util.Log
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.Toast
import androidx.annotation.ColorInt
import androidx.core.graphics.toColorInt
import androidx.fragment.app.FragmentActivity
import androidx.fragment.app.commitNow
import androidx.lifecycle.lifecycleScope
import androidx.viewpager.widget.ViewPager
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import org.readium.r2.navigator.DecorableNavigator
import org.readium.r2.navigator.Decoration
import org.readium.r2.navigator.epub.EpubNavigatorFragment
import org.readium.r2.navigator.epub.EpubPreferences
import org.readium.r2.navigator.HyperlinkNavigator
import org.readium.r2.navigator.input.InputListener
import org.readium.r2.navigator.input.KeyEvent as ReadiumKeyEvent
import org.readium.r2.navigator.input.TapEvent
import org.readium.r2.navigator.preferences.ColumnCount
import org.readium.r2.navigator.preferences.FontFamily
import org.readium.r2.navigator.preferences.ReadingProgression
import org.readium.r2.navigator.preferences.TextAlign
import org.readium.r2.navigator.util.DirectionalNavigationAdapter
import org.readium.r2.shared.ExperimentalReadiumApi
import org.readium.r2.shared.InternalReadiumApi
import org.readium.r2.shared.extensions.toMap
import org.readium.r2.shared.publication.Locator
import org.readium.r2.shared.publication.epub.EpubLayout
import org.readium.r2.shared.publication.presentation.presentation
import org.readium.r2.shared.util.AbsoluteUrl
import org.readium.r2.shared.util.Url
import org.readium.r2.shared.util.fromEpubHref
import org.json.JSONArray
import org.json.JSONObject
import org.readium.r2.shared.publication.Link
import kotlin.math.abs
import kotlin.math.ceil
import java.io.File

data class Highlight(val id: String, @ColorInt val color: Int, val locator: Locator)

data class EpubBookmark(val id: String, val locator: Locator)

data class CustomFont(val uri: String, val name: String, val type: String)

class ReadingStyle(json: JSONObject) {
    private fun JSONObject.spacing(name: String, default: Double = 0.0): Double =
        optDouble(name).takeIf { it.isFinite() && it >= 0 } ?: default

    val preferences = EpubPreferences(
        paragraphSpacing = json.spacing("paragraphSpacing", 0.5),
        paragraphIndent = json.optDouble("paragraphIndent").takeIf { it.isFinite() },
        wordSpacing = json.spacing("wordSpacing").takeIf { it > 0 },
        // Readium 3.1.2 halves this preference when converting to CSS rem.
        letterSpacing = json.spacing("letterSpacing").takeIf { it > 0 }?.times(2),
        hyphens = when (json.optString("hyphens")) {
            "on" -> true
            "off" -> false
            else -> null
        },
        columnCount = when (json.optString("columns")) {
            "1" -> ColumnCount.ONE
            "2" -> ColumnCount.TWO
            else -> ColumnCount.AUTO
        },
    )
    val intensity = json.spacing("intensity", 1.0).coerceAtMost(1.0)
    val focus = json.spacing("focus").coerceAtMost(1.0)
    val keepPaused = json.optBoolean("keepPaused")
    val sheetTop = json.optDouble("sheetTop").takeIf { it.isFinite() }
}

data class Props(
    var bookUuid: String?,
    var locator: Locator?,
    var isPlaying: Boolean?,
    var highlights: List<Highlight>?,
    var bookmarks: List<EpubBookmark>?,
    var readaloudColor: Int?,
    var readaloudDecoratorStyle: String?,
    var customFonts: List<CustomFont>?,
    @ColorInt var foreground: Int?,
    @ColorInt var background: Int?,
    var fontFamily: FontFamily?,
    var lineHeight: Double?,
    var readingStyle: ReadingStyle,
    var cueScript: String,
    var fontSize: Double?,
    var textAlign: TextAlign?,
    var marginLeft: Int?,
    var marginRight: Int?,
    var scrollMode: Boolean?,
    var narrationEnabled: Boolean? = null,
    var narrationSuspended: Boolean? = null,
    var narrationNavigationHeld: Boolean? = null,
    var narrationDetached: Boolean? = null,
)


data class FinalizedProps(
    var bookUuid: String,
    var locator: Locator?,
    var isPlaying: Boolean,
    var highlights: List<Highlight>,
    val bookmarks: List<EpubBookmark>,
    var readaloudColor: Int,
    var readaloudDecoratorStyle: String,
    var customFonts: List<CustomFont>,
    @ColorInt var foreground: Int,
    @ColorInt var background: Int,
    var fontFamily: FontFamily,
    var lineHeight: Double,
    val readingStyle: ReadingStyle,
    val cueScript: String,
    var fontSize: Double,
    var textAlign: TextAlign,
    var marginLeft: Int,
    var marginRight: Int,
    var scrollMode: Boolean,
    val narrationEnabled: Boolean,
    val narrationSuspended: Boolean,
    val narrationNavigationHeld: Boolean,
)


@SuppressLint("ViewConstructor", "ResourceType")
class EpubView(context: Context, appContext: AppContext) : ExpoView(context, appContext),
    EpubNavigatorFragment.Listener, EpubNavigatorFragment.PaginationListener,
    DecorableNavigator.Listener, HyperlinkNavigator.Listener {

    companion object {
        @Volatile
        var current: EpubView? = null

        // Share of the reader width on each side that turns pages. Readium's
        // default (30%) left only the middle 40% of a tablet page safe for
        // taps, so double-taps to move narration often flipped the page.
        private const val PAGE_TURN_EDGE_PERCENT = 0.15
        // Readium's default minimum edge, in pixels.
        private const val MIN_PAGE_TURN_EDGE_SIZE = 80.0
        // How long a resize waits for the web view to re-paginate before
        // returning to the reader's place.
        private const val RESIZE_SETTLE_MS = 600L
        // Readium's page snap runs on for several hundred milliseconds after
        // the web view reports `scrollend`. A page is at rest once it has not
        // scrolled for this long and, when paginated, sits on a page boundary.
        private const val VIEWPORT_QUIET_MS = 120
        private const val VIEWPORT_SETTLE_POLL_MS = 50L
        private const val ECHO_WINDOW_MS = 2_000L
        private const val XRAY_MENTION_GROUP = "xray-mention"
    }

    // Required for proper layout! Forces Expo to
    // use the Android layout system for this view,
    // rather than React Native's. Without this,
    // the ViewPager and WebViews will be laid out
    // incorrectly
    override val shouldUseAndroidLayout = true

    // Expo's shouldUseAndroidLayout only measures/layouts the ExpoView itself,
    // not children. Override requestLayout to propagate through the view tree.
    // See: https://github.com/readium/kotlin-toolkit/discussions/737
    override fun requestLayout() {
        super.requestLayout()
        post {
            measureAndLayoutRecursively(this)
        }
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN && !detachedResizePending) {
            cancelResizeRestore()
        }
        if (props?.narrationEnabled == true) {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    touchDownX = event.x
                    touchDownY = event.y
                    touchInProgress = true
                    narrationNeedsUpdate = true
                    readerMovementSettleJob?.cancel()
                    cancelNarrationMovement()
                }
                MotionEvent.ACTION_MOVE -> {
                    if (abs(event.x - touchDownX) > touchSlop || abs(event.y - touchDownY) > touchSlop)
                        armReaderMovement()
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    touchInProgress = false
                    settleReaderMovement()
                }
            }
        }
        return super.dispatchTouchEvent(event)
    }

    override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_SCROLL &&
            (event.getAxisValue(MotionEvent.AXIS_VSCROLL) != 0f ||
                event.getAxisValue(MotionEvent.AXIS_HSCROLL) != 0f)
        ) {
            armReaderMovement()
            settleReaderMovement()
        }
        return super.dispatchGenericMotionEvent(event)
    }

    override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
        super.onWindowFocusChanged(hasWindowFocus)
        if (hasWindowFocus) reflowFocus?.complete(Unit)
        if (props?.narrationEnabled != true) return
        if (hasWindowFocus) updateNarration()
        else cancelNarrationMovement()
    }

    // When the WebView has an active InputConnection (after a touch/tap), Android routes
    // the next key's ACTION_DOWN through the IME dispatch path (ViewRootImpl.dispatchKeyFromIme),
    // which calls dispatchKeyEventPreIme directly on the view hierarchy — bypassing
    // Activity.dispatchKeyEvent entirely. By intercepting here, we handle both cases:
    //   - Normal (WebView not focused): Activity.dispatchKeyEvent fires first, returns true,
    //     view hierarchy never sees it → no double navigation.
    //   - After touch (WebView focused): Activity never sees DOWN, we catch it here → works.
    override fun dispatchKeyEventPreIme(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN) {
            when (event.keyCode) {
                93, 117 -> {
                    turnPage(forward = true, animated = false)
                    return true
                }
                92 -> {
                    turnPage(forward = false, animated = false)
                    return true
                }
            }
        }
        return super.dispatchKeyEventPreIme(event)
    }

    private fun measureAndLayoutRecursively(view: android.view.View) {
        view.forceLayout()
        view.measure(
            MeasureSpec.makeMeasureSpec(view.width, MeasureSpec.EXACTLY),
            MeasureSpec.makeMeasureSpec(view.height, MeasureSpec.EXACTLY)
        )
        view.layout(view.left, view.top, view.right, view.bottom)
        (view as? android.view.ViewGroup)?.let { vg ->
            for (i in 0 until vg.childCount) {
                measureAndLayoutRecursively(vg.getChildAt(i))
            }
        }
    }

    val onLocatorChange by EventDispatcher()
    val onReaderMovement by EventDispatcher()
    val onNarrationFollowChange by EventDispatcher()
    val onMiddleTouch by EventDispatcher()
    val onBookmarkPageChanged by EventDispatcher()
    val onDoubleTouch by EventDispatcher()
    val onSelection by EventDispatcher()
    val onHighlightTap by EventDispatcher()
    val onShowFootnote by EventDispatcher()

    var navigator: EpubNavigatorFragment? = null
    var player: AudiobookPlayer? = null

    var locationEmitter: Job? = null

    private var changingResource = false
    private var lastEmittedLocator: Locator? = null
    // Emitted positions React has not echoed back as a prop yet, oldest first.
    private val unechoedLocators = ArrayDeque<Pair<Locator, Long>>()
    private var firstPageLoaded = CompletableDeferred<Unit>()
    private val scrollModeChapterNavigator = ScrollModeChapterNavigator()
    private var displayedLocator: Locator? = null
    private var displayedLocatorRevision = 0L
    private var referenceNavigationGeneration = 0L
    private var referenceNavigationJob: Job? = null
    private var referenceNavigationResult: CompletableDeferred<Boolean>? = null
    private var referenceViewport: Locator? = null
    private data class XrayMention(val decoration: Decoration, val visibilityScript: String?)
    private var xrayMention: XrayMention? = null
    private var xrayDecorationJob: Job? = null
    // The first element on screen. A rotation or resize re-paginates the
    // chapter, and Readium keeps the same share of it, which shows other
    // text; returning to this element keeps the reader's place.
    private var readingAnchor: Locator? = null
    private var resizeRestoreJob: Job? = null
    private var reflowFocus: CompletableDeferred<Unit>? = null
    private var bookmarkPageJob: Job? = null
    // Keep the same text anchor through consecutive rotations. The first
    // visible word on the resized page can be earlier than the original one.
    private var detachedResizeAnchor: Locator? = null
    private var detachedResizePending = false
    private var viewportLayoutRevision = 0L
    private var cueJob: Job? = null
    private var publicationBase: AbsoluteUrl? = null
    private var readerScrollInProgress = false
    private var narrationDetached = false
    private var cueDetached = false
    private var narrationDirection: String? = null
    private var narrationFollowJob: Job? = null
    private var pageCrossingJob: Job? = null
    private var narrationNeedsUpdate = false
    private var selectionActive = false
    private var needsVisibilityCheck = false
    private var touchInProgress = false
    private var touchDownX = 0f
    private var touchDownY = 0f
    private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop
    private var readerMovementOrigin: Locator? = null
    private var readerMovementRevision = 0L
    private var readerMovementSettleJob: Job? = null
    private var readerResourceChangingFrom: Url? = null
    private var resourcePager: ViewPager? = null
    private val resourcePagerListener = object : ViewPager.SimpleOnPageChangeListener() {
        override fun onPageSelected(position: Int) {
            refreshCue()
            val origin = readerMovementOrigin ?: return
            readerResourceChangingFrom = origin.href
            readerMovementOrigin = null
            readerMoved(readingAnchor ?: origin)
        }
    }
    private var fragmentResource: Url? = null

    private val activity: FragmentActivity?
        get() = appContext.currentActivity as FragmentActivity?

    var pendingProps: Props = Props(
        bookUuid = null,
        locator = null,
        isPlaying = null,
        highlights = null,
        bookmarks = null,
        readaloudColor = null,
        readaloudDecoratorStyle = null,
        customFonts = null,
        foreground = null,
        background = null,
        fontFamily = null,
        lineHeight = null,
        readingStyle = ReadingStyle(JSONObject()),
        cueScript = "",
        fontSize = null,
        textAlign = null,
        marginLeft = null,
        marginRight = null,
        scrollMode = null
    )
    var props: FinalizedProps? = null

    // @font-face rules for the fonts imported by the user, see injectCustomFonts()
    private var customFontsCss: String = ""

    // Readium can only serve the font sources of `addFontFamilyDeclaration` from the app's
    // assets, so the fonts imported by the user are embedded as data URLs instead.
    private fun applyCustomFonts(customFonts: List<CustomFont>) {
        customFontsCss = ""

        activity?.lifecycleScope?.launch {
            val css = withContext(Dispatchers.IO) { buildCustomFontsCss(customFonts) }

            customFontsCss = css
            injectCustomFonts()
        }
    }

    private fun buildCustomFontsCss(customFonts: List<CustomFont>): String =
        customFonts.mapNotNull { font ->
            val family = font.name
                .filterNot { it == '"' || it == '\\' || it.code < 0x20 || it.code == 0x7f }
                .trim()
            if (family.isEmpty()) return@mapNotNull null

            val bytes = try {
                File(Uri.parse(font.uri).path ?: font.uri).readBytes()
            } catch (e: Exception) {
                Log.w("StorytellerFonts", "Could not read the custom font ${font.name}", e)
                null
            } ?: return@mapNotNull null

            val type = if (font.type.equals("otf", ignoreCase = true)) "otf" else "ttf"
            val source = Base64.encodeToString(bytes, Base64.NO_WRAP)

            "@font-face { font-family: \"$family\"; font-style: normal; font-weight: normal;" +
                " src: url(data:font/$type;base64,$source) }"
        }.joinToString("\n")

    private fun injectCustomFonts() {
        val css = customFontsCss
        if (css.isEmpty()) return

        activity?.lifecycleScope?.launch {
            navigator?.evaluateJavascript(
                """
                (function() {
                  var style = document.getElementById('storyteller-custom-fonts');
                  if (!style) {
                    style = document.createElement('style');
                    style.id = 'storyteller-custom-fonts';
                    document.head.appendChild(style);
                  }
                  const css = ${JSONObject.quote(css)};
                  if (style.textContent !== css) style.textContent = css;
                })();
                """.trimIndent()
            )
        }
    }

    private fun isSameLocatorPosition(lhs: Locator?, rhs: Locator?): Boolean {
        if (lhs == null || rhs == null) {
            return lhs == null && rhs == null
        }

        if (lhs.href != rhs.href) return false

        val lhsFragment = lhs.locations.fragments.firstOrNull()
        val rhsFragment = rhs.locations.fragments.firstOrNull()
        if (lhsFragment != null || rhsFragment != null) {
            return lhsFragment == rhsFragment
        }

        val lhsProgression = lhs.locations.progression
        val rhsProgression = rhs.locations.progression
        if (lhsProgression != null || rhsProgression != null) {
            return lhsProgression != null &&
                rhsProgression != null &&
                abs(lhsProgression - rhsProgression) < 0.00001
        }

        return true
    }

    private fun emitLocatorChange(locator: Locator) {
        lastEmittedLocator = locator
        unechoedLocators.addLast(locator to SystemClock.uptimeMillis())
        onLocatorChange(locator.toJSON().toMap())
    }

    // While the reader keeps moving, the echo of an earlier position can arrive
    // after a newer one was emitted. It is not a request to go back there. The
    // age limit keeps a real jump to a page seen a moment ago working.
    private fun isEcho(locator: Locator?): Boolean {
        val oldest = SystemClock.uptimeMillis() - ECHO_WINDOW_MS
        while ((unechoedLocators.firstOrNull()?.second ?: oldest) < oldest) unechoedLocators.removeFirst()
        val index = unechoedLocators.indexOfLast { isSameLocatorPosition(it.first, locator) }
        repeat(index + 1) { unechoedLocators.removeFirst() }
        return index >= 0 || isSameLocatorPosition(locator, lastEmittedLocator)
    }

    private fun cancelNarrationMovement() {
        narrationFollowJob?.cancel()
        narrationFollowJob = null
        pageCrossingJob?.cancel()
        pageCrossingJob = null
        player?.cancelScheduledClipEvent()
    }

    private fun beginProgrammaticMove() {
        readerMovementOrigin = null
        readerResourceChangingFrom = null
        readerScrollInProgress = false
    }

    private fun cancelResizeRestore() {
        detachedResizePending = false
        resizeRestoreJob?.cancel()
        resizeRestoreJob = null
    }

    private fun armReaderMovement() {
        cancelResizeRestore()
        if (props?.narrationEnabled != true) return
        if (readerMovementOrigin == null) {
            readerMovementOrigin = navigator?.currentLocator?.value
            readerMovementRevision = displayedLocatorRevision
        }
        if (narrationFollowJob != null || pageCrossingJob != null) {
            cancelNarrationMovement()
        }
    }

    @JavascriptInterface
    fun onWebViewportScrolled(resource: String, settled: Boolean) {
        post {
            val nav = navigator ?: return@post
            val href = Uri.decode(nav.currentLocator.value.href.removeFragment().toString()).trimStart('/')
            if (!Uri.decode(resource).endsWith("/$href")) return@post
            if (settled) {
                if (readerScrollInProgress) {
                    readerScrollInProgress = false
                    updateNarration()
                }
                return@post
            }
            if (readerScrollInProgress) {
                // Already reported: a drag scrolls on every frame.
                readerMovementOrigin = null
            } else if (readerMovementOrigin != null) {
                // This is a physical WebView scroll, not merely a finger drag.
                // A Readium locator will follow after the scroll settles.
                readerMovementOrigin = null
                readerScrollInProgress = true
                readerMoved(readingAnchor ?: nav.currentLocator.value)
            }
        }
    }

    private fun hasPendingReaderMovement(): Boolean = readerMovementOrigin != null

    // A drag that turned no page leaves only its armed origin behind. Once
    // the viewport rests, a changed page detaches narration and an unchanged
    // one clears the origin so narration can be followed again.
    private fun settleReaderMovement() {
        if (props?.narrationEnabled != true) return
        readerMovementSettleJob?.cancel()
        readerMovementSettleJob = null
        val nav = navigator
        if (readerMovementOrigin == null || nav == null) {
            if (narrationNeedsUpdate) updateNarration()
            return
        }
        readerMovementSettleJob = activity?.lifecycleScope?.launch {
            while (navigator === nav && !touchInProgress) {
                val origin = readerMovementOrigin ?: break
                if (readerResourceChangingFrom == null && isViewportSettled(nav) &&
                    readerMovementOrigin === origin && !touchInProgress
                ) {
                    readerMovementOrigin = null
                    val current = nav.currentLocator.value
                    if (readerMovementRevision != displayedLocatorRevision ||
                        !isSameLocatorPosition(origin, current)
                    ) readerMoved(readingAnchor ?: current)
                    break
                }
                delay(VIEWPORT_SETTLE_POLL_MS)
            }
            if (navigator === nav && !touchInProgress && narrationNeedsUpdate) updateNarration()
        }
    }

    private fun viewportSettledScript(): String {
        val aligned = if (props?.scrollMode == true) "true" else
            "Math.abs(scrollX / document.documentElement.getBoundingClientRect().width - " +
                "Math.round(scrollX / document.documentElement.getBoundingClientRect().width)) < 0.01"
        return "(performance.now() - (globalThis.storyteller?.lastScrollAt ?? -Infinity) >= " +
            "$VIEWPORT_QUIET_MS && $aligned)"
    }

    private suspend fun isViewportSettled(nav: EpubNavigatorFragment): Boolean =
        nav.evaluateJavascript(viewportSettledScript()) == "true"

    // Every page change the reader starts detaches narration at once.
    private fun readerTurnedPage() {
        armReaderMovement()
        if (props?.narrationEnabled != true) return
        val current = navigator?.currentLocator?.value ?: return
        readerMovementOrigin = null
        readerMoved(readingAnchor ?: current)
    }

    private fun readerMoved(locator: Locator) {
        referenceViewport = null
        detachedResizeAnchor = null
        detachedResizePending = false
        if (!narrationDetached && props?.isPlaying == true) {
            // updateNarration restyles the page once it rests: recolouring a
            // whole chapter here would stall the first frames of the drag.
            narrationDetached = true
            cancelNarrationMovement()
        }
        onReaderMovement(mapOf(
            "locator" to locator.toJSON().toMap(),
            "detached" to narrationDetached,
        ))
    }

    fun turnPage(forward: Boolean, animated: Boolean = true) {
        if (props?.narrationEnabled == true && props?.scrollMode == true) {
            handleScrollModeEdgeTap(forward)
            return
        }
        val nav = navigator ?: return
        val accepted = if (forward) nav.goForward(animated) else nav.goBackward(animated)
        if (accepted) readerTurnedPage()
    }

    private fun narrationIsProtected(): Boolean =
        selectionActive || props?.narrationSuspended == true || !hasWindowFocus()

    private fun canFollowNarration(): Boolean =
        props?.narrationEnabled == true && props?.isPlaying == true && liveNarration()?.playing == true &&
            !narrationDetached && !narrationIsProtected() && !touchInProgress &&
            !readerScrollInProgress && readerResourceChangingFrom == null && !hasPendingReaderMovement() &&
            props?.narrationNavigationHeld != true &&
            referenceNavigationJob?.isActive != true && resizeRestoreJob?.isActive != true

    private fun liveNarration(): NarrationSnapshot? =
        player?.narrationSnapshot?.takeIf { it.bookUuid == props?.bookUuid }

    fun narrationChanged() {
        if (current !== this || props?.narrationEnabled != true) return
        refreshCue()
        cancelNarrationMovement()
        updateNarration()
    }

    private data class NarrationViewport(
        val relation: String?,
        // The sentence's first line is on screen.
        val startVisible: Boolean,
        val settled: Boolean,
    )

    private suspend fun narrationViewportRelation(nav: EpubNavigatorFragment, locator: Locator): NarrationViewport {
        val unknown = NarrationViewport(relation = null, startVisible = false, settled = true)
        val fragment = locator.locations.fragments.firstOrNull() ?: return unknown
        val viewportResource = nav.currentLocator.value.href.removeFragment()
        val narrationResource = locator.href.removeFragment()
        if (!viewportResource.isEquivalent(narrationResource)) {
            if (!narrationDetached && !needsVisibilityCheck) return unknown
            val resources = BookService.getPublication(props?.bookUuid ?: return unknown)?.readingOrder ?: return unknown
            for (link in resources) {
                val resource = link.url().removeFragment()
                if (resource.isEquivalent(viewportResource)) return unknown.copy(relation = "ahead")
                if (resource.isEquivalent(narrationResource)) return unknown.copy(relation = "behind")
            }
            return unknown
        }
        val result = nav.evaluateJavascript("""
            (function() {
                const settled = ${viewportSettledScript()};
                if (!(${matchesDocument(locator)})) return null;
                const sentence = document.getElementById(${JSONObject.quote(fragment)});
                if (!sentence) return { relation: null, start: false, settled };
                const rects = Array.from(sentence.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0);
                if (!rects.length) return { relation: null, start: false, settled };
                const onScreen = rect =>
                    rect.right > 0 && rect.left < innerWidth && rect.bottom > 0 && rect.top < innerHeight;
                const start = onScreen(rects[0]);
                if (rects.some(onScreen)) return { relation: "visible", start, settled };
                const first = rects[0];
                const ahead = ${when {
                    props?.scrollMode == true -> "first.top >= innerHeight"
                    nav.overflow.value.readingProgression == ReadingProgression.RTL -> "first.right <= 0"
                    else -> "first.left >= innerWidth"
                }};
                return { relation: ahead ? "ahead" : "behind", start: false, settled };
            })();
        """.trimIndent())?.takeUnless { it == "null" } ?: return unknown
        val json = JSONObject(result)
        return NarrationViewport(
            relation = if (json.isNull("relation")) null else json.getString("relation"),
            startVisible = json.getBoolean("start"),
            settled = json.getBoolean("settled"),
        )
    }

    private fun protectNarration() {
        if (needsVisibilityCheck) return
        needsVisibilityCheck = true
        onNarrationFollowChange(mapOf("kind" to "protected"))
    }

    private fun finishNarrationProtection() {
        if (!needsVisibilityCheck) return
        needsVisibilityCheck = false
        val locator = readingAnchor ?: navigator?.currentLocator?.value ?: return
        onNarrationFollowChange(mapOf("kind" to "released", "locator" to locator.toJSON().toMap()))
    }

    private fun updateNarration() {
        if (props?.narrationEnabled != true) return
        if (props?.isPlaying != true && !narrationDetached && !needsVisibilityCheck) return
        narrationNeedsUpdate = true
        if (detachedResizePending) {
            restoreDetachedViewport()
            return
        }
        if (narrationIsProtected()) return
        if (props?.narrationNavigationHeld == true) {
            finishNarrationProtection()
            return
        }
        if (touchInProgress || readerScrollInProgress ||
            readerResourceChangingFrom != null || hasPendingReaderMovement() ||
            referenceNavigationJob?.isActive == true ||
            resizeRestoreJob?.isActive == true || !firstPageLoaded.isCompleted
        ) return
        val nav = navigator ?: return
        val narration = liveNarration()
        if (narration == null) {
            finishNarrationProtection()
            return
        }
        val locator = narration.locator
        val scope = activity?.lifecycleScope ?: return
        narrationFollowJob?.cancel()
        narrationFollowJob = scope.launch {
            val revision = displayedLocatorRevision
            val layoutRevision = viewportLayoutRevision
            val viewport = narrationViewportRelation(nav, locator)
            val visible = viewport.relation == "visible"
            if (!isActive || navigator !== nav || liveNarration() !== narration) return@launch
            val wasDetached = narrationDetached
            val checkingProtection = needsVisibilityCheck
            if ((wasDetached || checkingProtection) && (!viewport.settled ||
                    revision != displayedLocatorRevision || layoutRevision != viewportLayoutRevision)
            ) {
                // Measure again on the page the viewport comes to rest on.
                delay(VIEWPORT_SETTLE_POLL_MS)
                post { updateNarration() }
                return@launch
            }
            narrationNeedsUpdate = false
            needsVisibilityCheck = false
            if (wasDetached || checkingProtection) {
                // Once the reader has moved away, narration is followed again
                // only when its sentence starts on the page they settled on.
                val following = if (wasDetached) viewport.startVisible else visible
                narrationDetached = !following
                if (!narrationDetached) detachedResizeAnchor = null
                if (narrationDetached != cueDetached) refreshCue()
                val direction = when {
                    following -> null
                    visible -> "behind"
                    else -> viewport.relation
                }
                if (checkingProtection || narrationDetached != wasDetached || direction != narrationDirection) {
                    narrationDirection = direction
                    onNarrationFollowChange(buildMap {
                        put("locator", (readingAnchor ?: nav.currentLocator.value).toJSON().toMap())
                        put("kind", if (checkingProtection) "released" else "viewport")
                        put("sentenceVisible", following)
                        if (direction != null) put("direction", direction)
                    })
                }
                if (narrationDetached) {
                    if (!wasDetached) player?.cancelScheduledClipEvent()
                    return@launch
                }
            }
            if (!canFollowNarration()) return@launch
            if (!visible) {
                beginProgrammaticMove()
                changingResource = locator.href != nav.currentLocator.value.href
                nav.go(locator, animated = false)
            } else if (props?.scrollMode == true && !wasDetached && !checkingProtection) {
                beginProgrammaticMove()
                scrollFragmentIntoView(locator)
            } else if (props?.scrollMode == false && !wasDetached) {
                // A sentence that was already playing when narration was
                // rejoined may be past its page break; turning now would
                // carry the reader off the page they just chose.
                schedulePagedClipChanged(narration)
            }
        }
    }

    private data class LayoutChange(
        val finalProps: FinalizedProps,
        val layoutModeChanged: Boolean,
        val enteredPageLayout: Boolean,
        val locatorChangedFromExternalUpdate: Boolean,
    )

    private interface EpubLayoutBehavior {

        fun shouldNavigateToLocator(view: EpubView, change: LayoutChange): Boolean
        fun navigateToLocator(view: EpubView, locator: Locator)
        fun handleExternalLocatorChange(
            view: EpubView,
            change: LayoutChange,
            didNavigateToLocator: Boolean
        )
        fun onTap(
            view: EpubView,
            event: TapEvent,
            directionalNavigationAdapter: DirectionalNavigationAdapter
        ): Boolean
        suspend fun isProgressionVisible(
            view: EpubView,
            currentLocator: Locator,
            progression: Double
        ): Boolean?
    }

    private object PagedLayoutBehavior : EpubLayoutBehavior {
        override fun shouldNavigateToLocator(view: EpubView, change: LayoutChange): Boolean {
            return change.locatorChangedFromExternalUpdate && !change.enteredPageLayout
        }

        override fun navigateToLocator(view: EpubView, locator: Locator) {
            view.go(locator)
        }

        override fun handleExternalLocatorChange(
            view: EpubView,
            change: LayoutChange,
            didNavigateToLocator: Boolean
        ) = Unit

        override fun onTap(
            view: EpubView,
            event: TapEvent,
            directionalNavigationAdapter: DirectionalNavigationAdapter
        ): Boolean = directionalNavigationAdapter.onTap(event).also { accepted ->
            if (accepted) view.readerTurnedPage()
        }

        override suspend fun isProgressionVisible(
            view: EpubView,
            currentLocator: Locator,
            progression: Double
        ): Boolean? = view.isPagedProgressionVisible(currentLocator, progression)
    }

    private object ScrollLayoutBehavior : EpubLayoutBehavior {
        override fun shouldNavigateToLocator(view: EpubView, change: LayoutChange): Boolean {
            val currentLocator = view.navigator?.currentLocator?.value
            return change.finalProps.locator?.let { locator ->
                change.layoutModeChanged ||
                    (change.locatorChangedFromExternalUpdate && locator.href != currentLocator?.href)
            } ?: false
        }

        override fun navigateToLocator(view: EpubView, locator: Locator) {
            view.go(locator, scrollAfterNavigation = true)
        }

        override fun handleExternalLocatorChange(
            view: EpubView,
            change: LayoutChange,
            didNavigateToLocator: Boolean
        ) {
            val locator = change.finalProps.locator ?: return
            if (!didNavigateToLocator && change.locatorChangedFromExternalUpdate && !change.finalProps.isPlaying) {
                // In active playback, same-resource updates are centered below; go() top-aligns first.
                view.go(locator, scrollAfterNavigation = true)
            }
        }

        override fun onTap(
            view: EpubView,
            event: TapEvent,
            directionalNavigationAdapter: DirectionalNavigationAdapter
        ): Boolean {
            val width = view.navigator?.publicationView?.width?.toDouble() ?: return false
            val horizontalEdgeSize =
                maxOf(MIN_PAGE_TURN_EDGE_SIZE, PAGE_TURN_EDGE_PERCENT * width)
            val x = event.point.x.toDouble()

            return when {
                x <= horizontalEdgeSize -> {
                    view.handleScrollModeEdgeTap(goForward = false)
                    true
                }
                x >= width - horizontalEdgeSize -> {
                    view.handleScrollModeEdgeTap(goForward = true)
                    true
                }
                else -> false
            }
        }

        override suspend fun isProgressionVisible(
            view: EpubView,
            currentLocator: Locator,
            progression: Double
        ): Boolean? = view.isScrollProgressionVisible(progression)
    }

    private fun layoutBehavior(props: FinalizedProps? = this.props): EpubLayoutBehavior =
        if (props?.scrollMode == true) ScrollLayoutBehavior else PagedLayoutBehavior

    fun layoutPreferences(): EpubPreferences {
        val current = props!!
        val layout = current.readingStyle.preferences
        return layout.copy(
            backgroundColor = org.readium.r2.navigator.preferences.Color(current.background),
            columnCount = if (current.scrollMode) null else layout.columnCount,
            fontFamily = current.fontFamily,
            fontSize = current.fontSize,
            lineHeight = current.lineHeight,
            scroll = current.scrollMode,
            textAlign = current.textAlign,
            textColor = org.readium.r2.navigator.preferences.Color(current.foreground),
        )
    }

    fun finalizeProps() {
        val oldProps = props

        val finalProps =
            FinalizedProps(
                bookUuid = pendingProps.bookUuid!!,
                locator = pendingProps.locator,
                isPlaying = pendingProps.isPlaying ?: oldProps?.isPlaying ?: false,
                highlights = pendingProps.highlights ?: oldProps?.highlights ?: listOf(),
                bookmarks = pendingProps.bookmarks ?: oldProps?.bookmarks ?: listOf(),
                readaloudColor = pendingProps.readaloudColor
                    ?: oldProps?.readaloudColor ?: 0xffffff00.toInt(),
                readaloudDecoratorStyle = pendingProps.readaloudDecoratorStyle
                    ?: oldProps?.readaloudDecoratorStyle ?: "highlight",
                customFonts = pendingProps.customFonts ?: oldProps?.customFonts ?: listOf(),
                foreground = pendingProps.foreground
                    ?: oldProps?.foreground ?: "#111111".toColorInt(),
                background = pendingProps.background
                    ?: oldProps?.background ?: "#FFFFFF".toColorInt(),
                fontFamily = pendingProps.fontFamily
                    ?: oldProps?.fontFamily ?: FontFamily("Literata"),
                lineHeight = pendingProps.lineHeight ?: oldProps?.lineHeight ?: 1.4,
                readingStyle = pendingProps.readingStyle,
                cueScript = pendingProps.cueScript,
                fontSize = pendingProps.fontSize ?: oldProps?.fontSize ?: 1.0,
                textAlign = pendingProps.textAlign ?: oldProps?.textAlign ?: TextAlign.JUSTIFY,
                marginLeft = pendingProps.marginLeft ?: oldProps?.marginLeft ?: 0,
                marginRight = pendingProps.marginRight ?: oldProps?.marginRight ?: 0,
                scrollMode = pendingProps.scrollMode ?: oldProps?.scrollMode ?: false,
                narrationEnabled = pendingProps.narrationEnabled == true,
                narrationSuspended = pendingProps.narrationSuspended == true,
                narrationNavigationHeld = pendingProps.narrationNavigationHeld == true
            )

        props = finalProps
        val resumedNarration = oldProps?.narrationSuspended == true && !finalProps.narrationSuspended
        if (finalProps.narrationEnabled) {
            if (oldProps == null || oldProps.bookUuid != finalProps.bookUuid) {
                narrationDetached = pendingProps.narrationDetached == true
                needsVisibilityCheck = false
            }
            if (oldProps?.narrationNavigationHeld == true && !finalProps.narrationNavigationHeld &&
                pendingProps.narrationDetached == false
            ) {
                // A confirmed play-here can start in the visible tail of a
                // sentence whose first line was on the previous page.
                narrationDetached = false
                narrationDirection = null
            }
            if ((finalProps.narrationSuspended || selectionActive) &&
                (finalProps.isPlaying || oldProps?.isPlaying == true || narrationDetached)
            ) protectNarration()
            if ((finalProps.narrationSuspended && oldProps?.narrationSuspended != true) ||
                (finalProps.narrationNavigationHeld && oldProps?.narrationNavigationHeld != true) ||
                (!finalProps.isPlaying && oldProps?.isPlaying == true)
            ) cancelNarrationMovement()
        }
        if (finalProps.locator != oldProps?.locator && finalProps.locator != referenceViewport) {
            referenceViewport = null
        }
        val scrollModeChanged = oldProps?.let { finalProps.scrollMode != it.scrollMode } ?: false
        if (scrollModeChanged) cancelReferenceNavigation()
        val customFontsChanged = finalProps.customFonts != oldProps?.customFonts
        val fontFamilyChanged = finalProps.fontFamily != oldProps?.fontFamily
        val enteredPageLayout = oldProps?.scrollMode == true && !finalProps.scrollMode
        val locatorChangedFromExternalUpdate = finalProps.locator != null &&
            !isSameLocatorPosition(finalProps.locator, oldProps?.locator) &&
            !isEcho(finalProps.locator)
        if (locatorChangedFromExternalUpdate && resizeRestoreJob?.isActive == true) cancelResizeRestore()
        val playbackStarted = finalProps.isPlaying && oldProps?.isPlaying != true
        val layoutChange = LayoutChange(
            finalProps = finalProps,
            layoutModeChanged = scrollModeChanged,
            enteredPageLayout = enteredPageLayout,
            locatorChangedFromExternalUpdate = locatorChangedFromExternalUpdate,
        )
        val layoutBehavior = layoutBehavior(finalProps)

        val recreate = finalProps.bookUuid != oldProps?.bookUuid || customFontsChanged
        val themeChanged = finalProps.background != oldProps?.background ||
            finalProps.foreground != oldProps?.foreground
        val marginsChanged = finalProps.marginLeft != oldProps?.marginLeft ||
            finalProps.marginRight != oldProps?.marginRight
        val layout = finalProps.readingStyle.preferences
        val previousLayout = oldProps?.readingStyle?.preferences
        val typographyChanged = fontFamilyChanged || finalProps.fontSize != oldProps?.fontSize ||
            finalProps.lineHeight != oldProps?.lineHeight || finalProps.textAlign != oldProps?.textAlign ||
            layout != previousLayout

        if (recreate) {
            destroyNavigator()
            initializeNavigator()
        }

        if (customFontsChanged) {
            applyCustomFonts(finalProps.customFonts)
        }

        if (fontFamilyChanged) {
            injectCustomFonts()
        }

        if (!recreate && (typographyChanged || marginsChanged || scrollModeChanged) &&
            !locatorChangedFromExternalUpdate && firstPageLoaded.isCompleted
        ) restoreAfterReflow()
        if (!recreate && (typographyChanged || scrollModeChanged || themeChanged)) {
            navigator?.submitPreferences(layoutPreferences())
        }
        if (!recreate && (marginsChanged || scrollModeChanged || layout.columnCount != previousLayout?.columnCount)) {
            applyPageLayout(reset = true)
        }
        // An imperative jump controls the viewport until it has arrived. Its
        // confirmed locator is then echoed back as a prop, not a second jump.
        val ownsViewport = referenceNavigationJob?.isActive != true &&
            (!finalProps.narrationEnabled || (!finalProps.isPlaying && !narrationDetached &&
                !narrationIsProtected() && !finalProps.narrationNavigationHeld)) &&
            (referenceViewport == null || finalProps.locator != referenceViewport || scrollModeChanged)
        val shouldNavigateToLocator = ownsViewport && layoutBehavior.shouldNavigateToLocator(this, layoutChange)
        if (shouldNavigateToLocator) {
            finalProps.locator?.let { locator ->
                layoutBehavior.navigateToLocator(this, locator)
            }
        } else if (ownsViewport) {
            layoutBehavior.handleExternalLocatorChange(
                this,
                layoutChange,
                didNavigateToLocator = false
            )
        }

        if (finalProps.narrationEnabled || oldProps?.narrationEnabled == true) {
            if (recreate || themeChanged || typographyChanged || scrollModeChanged || marginsChanged ||
                finalProps.narrationEnabled != oldProps?.narrationEnabled ||
                finalProps.narrationNavigationHeld != oldProps?.narrationNavigationHeld ||
                finalProps.isPlaying != oldProps?.isPlaying ||
                finalProps.readingStyle !== oldProps?.readingStyle ||
                finalProps.cueScript != oldProps?.cueScript ||
                finalProps.readaloudColor != oldProps?.readaloudColor ||
                finalProps.readaloudDecoratorStyle != oldProps?.readaloudDecoratorStyle
            ) refreshCue()
        }

        if (finalProps.highlights != oldProps?.highlights) {
            decorateHighlights()
        }

        if (finalProps.bookmarks != oldProps?.bookmarks || scrollModeChanged) {
            updateBookmarkPage()
        }

        if (playbackStarted || resumedNarration || scrollModeChanged ||
            (oldProps?.narrationNavigationHeld == true && !finalProps.narrationNavigationHeld)
        ) updateNarration()
    }

    fun initializeNavigator() {
        val publication = BookService.getPublication(props!!.bookUuid) ?: return
        publicationBase = publication.baseUrl as? AbsoluteUrl ?: AbsoluteUrl("https://readium/publication/")!!

        val fragmentTag = resources.getString(R.string.epub_fragment_tag)
        val activity: FragmentActivity? = appContext.currentActivity as FragmentActivity?

        firstPageLoaded = CompletableDeferred()

        val listener = this
        val epubFragment = EpubFragment(
            publication,
            listener
        )

        activity?.supportFragmentManager?.commitNow {
            setReorderingAllowed(true)
            add(epubFragment, fragmentTag)
        }

        addView(epubFragment.view)

        navigator = epubFragment.navigator
        if (props?.narrationEnabled == true) {
            resourcePager = navigator?.publicationView
                ?.findViewById<ViewPager>(org.readium.r2.navigator.R.id.resourcePager)
                ?.also { it.addOnPageChangeListener(resourcePagerListener) }
        }

        decorateHighlights()

        navigator?.addDecorationListener("highlights", this)

        val directionalNavigationAdapter = DirectionalNavigationAdapter(
            navigator!!,
            minimumHorizontalEdgeSize = MIN_PAGE_TURN_EDGE_SIZE,
            horizontalEdgeThresholdPercent = PAGE_TURN_EDGE_PERCENT,
            animatedTransition = true,
        )

        navigator?.addInputListener(object : InputListener {
            override fun onTap(event: TapEvent): Boolean {
                return layoutBehavior().onTap(
                    this@EpubView,
                    event,
                    directionalNavigationAdapter
                )
            }

            override fun onKey(event: ReadiumKeyEvent): Boolean {
                return directionalNavigationAdapter.onKey(event).also { accepted ->
                    if (accepted) readerTurnedPage()
                }
            }
        })

        navigator?.addInputListener(object : InputListener {
            override fun onTap(event: TapEvent): Boolean {
                onMiddleTouch(mapOf())
                return true
            }
        })

        locationEmitter = activity?.lifecycleScope?.launch {
            firstPageLoaded.await()
            navigator?.currentLocator?.collect {
                onLocatorChanged(it)
            }
        }

        current = this
    }

    fun destroyNavigator() {
        cancelReferenceNavigation()
        cueJob?.cancel()
        cueJob = null
        if (props?.narrationEnabled == true) cancelNarrationMovement()
        beginProgrammaticMove()
        resourcePager?.removeOnPageChangeListener(resourcePagerListener)
        resourcePager = null
        xrayDecorationJob?.cancel()
        xrayDecorationJob = null
        xrayMention = null
        fragmentResource = null
        selectionActive = false
        referenceViewport = null
        displayedLocator = null
        readingAnchor = null
        resizeRestoreJob?.cancel()
        resizeRestoreJob = null
        bookmarkPageJob?.cancel()
        bookmarkPageJob = null
        detachedResizeAnchor = null
        detachedResizePending = false
        locationEmitter?.cancel()
        locationEmitter = null

        val navigator = this.navigator ?: return
        // Activity recreation can detach the old reader before Expo drops its view.
        val parent = navigator.parentFragment
        val container = parent?.view
        if (parent != null && parent.isAdded && !parent.parentFragmentManager.isDestroyed) {
            parent.parentFragmentManager.commitNow(allowStateLoss = true) {
                setReorderingAllowed(true)
                remove(parent)
            }
        }
        if (container != null) removeView(container)

        this.navigator = null

        if (current === this) {
            current = null
        }
    }

    private fun applyPageLayout(reset: Boolean = false) {
        val nav = navigator ?: return
        val current = props ?: return
        val css = buildString {
            if (current.marginLeft != 0 || current.marginRight != 0) {
                // Keep Readium's responsive gutter and border-box page width.
                append(":root[style] body {")
                append("padding-left: calc(var(--RS__pageGutter, 20px) + ${current.marginLeft}px) !important;")
                append("padding-right: calc(var(--RS__pageGutter, 20px) + ${current.marginRight}px) !important;}")
            }
            // The bundled CSS otherwise ignores explicit counts below its tablet breakpoint.
            if (!current.scrollMode && current.readingStyle.preferences.columnCount == ColumnCount.TWO) {
                append("@media (min-width:600px) { :root:not([style*=readium-scroll-on]) {")
                append("column-width:auto !important;column-count:2 !important;} }")
            }
        }
        if (css.isEmpty() && !reset) return
        val script = """
            (() => {
                const css = ${JSONObject.quote(css)};
                let sheet = document.getElementById("storyteller-page-layout");
                if (!css) { sheet?.remove(); return; }
                if (!sheet) {
                    sheet = document.createElementNS("http://www.w3.org/1999/xhtml", "style");
                    sheet.id = "storyteller-page-layout";
                    document.head.appendChild(sheet);
                }
                if (sheet.textContent !== css) sheet.textContent = css;
            })()
        """.trimIndent()
        // Apply before a preloaded chapter is turned into view, not after its
        // first navigation. Fixed-layout pages use a different WebView ID.
        for (page in nav.childFragmentManager.fragments) {
            val web = page.view?.findViewById<WebView>(org.readium.r2.navigator.R.id.webView) ?: continue
            if (web.visibility == VISIBLE) web.evaluateJavascript(script, null)
        }
    }

    private suspend fun emitCurrentLocator() {
        val nav = navigator ?: return
        if (referenceNavigationJob?.isActive == true) return
        val generation = referenceNavigationGeneration
        val layoutRevision = viewportLayoutRevision
        val currentLocator = nav.currentLocator.value
        // Readium can report the landing page before React echoes the confirmed
        // sentence. Comparing against the previous page would save its first
        // visible word over the sentence we just returned to.
        val propLocator = referenceViewport ?: props?.locator
        val positionInResource = propLocator?.takeIf {
            it.href.removeFragment().isEquivalent(currentLocator.href.removeFragment())
        }
        val isPropLocatorOnPage = positionInResource?.locations?.fragments?.firstOrNull()?.let {
            val result = nav.evaluateJavascript(
                """
            (function() {
                if (!globalThis.storyteller || !storyteller.isFirstClientRectOnScreen) return false;
                const element = document.getElementById(${JSONObject.quote(it)});
                return storyteller.isFirstClientRectOnScreen(element);
            })();
            """.trimIndent()
            )
            result?.let { Json.decodeFromString<Boolean?>(it) }
        } ?: positionInResource?.locations?.progression?.let {
            layoutBehavior().isProgressionVisible(this, currentLocator, it)
        } ?: false

        val measured = measureViewportLocator(nav, currentLocator, layoutRevision) ?: return
        if (generation != referenceNavigationGeneration ||
            !isSameLocatorPosition(propLocator, referenceViewport ?: props?.locator)
        ) return
        readingAnchor = measured
        if (measured === currentLocator) {
            if (!isPropLocatorOnPage) emitLocatorChange(currentLocator)
            return
        }

        if (measured.locations.fragments.isEmpty()) {
            val foundLocations = measured.locations.otherLocations
            val propLocations = propLocator?.locations?.otherLocations
            // A layout progression can remain "visible" after an overlapping
            // scroll or a page/spread boundary. Compare measured text bounds
            // too, so those turns (and the first measurement) still emit.
            // Bridge numbers can be Int or Double: compare their values.
            val sameTextBounds = propLocator?.href == currentLocator.href &&
                (foundLocations["textStart"] as? Number)?.toDouble() ==
                    (propLocations?.get("textStart") as? Number)?.toDouble() &&
                (foundLocations["textEnd"] as? Number)?.toDouble() ==
                    (propLocations?.get("textEnd") as? Number)?.toDouble() &&
                (foundLocations["textLength"] as? Number)?.toDouble() ==
                    (propLocations?.get("textLength") as? Number)?.toDouble()
            if (isPropLocatorOnPage && sameTextBounds) return
        } else if (isPropLocatorOnPage && (propLocator?.locations?.fragments?.size ?: 0) > 0) {
            // Keep the existing emission rule for sentence-fragment books.
            return
        }

        emitLocatorChange(measured)
    }

    private suspend fun measureViewportLocator(
        nav: EpubNavigatorFragment,
        current: Locator,
        layoutRevision: Long,
    ): Locator? {
        val found = nav.firstVisibleElementLocator()
        // The navigator can switch WebViews before its debounced locator
        // updates. Never attach measured text to a different resource.
        if (navigator !== nav || viewportLayoutRevision != layoutRevision ||
            resizeRestoreJob?.isActive == true || detachedResizePending ||
            nav.currentLocator.value != current ||
            (found != null && !found.href.removeFragment().isEquivalent(current.href.removeFragment()))
        ) return null
        return if (found == null || found === current) current else current.copy(
            locations = current.locations.copy(
                fragments = found.locations.fragments,
                otherLocations = found.locations.otherLocations,
            ),
        )
    }

    private data class BookmarkPage(val locator: Locator, val ids: List<String>)

    private suspend fun readBookmarkPage(): BookmarkPage? {
        val nav = navigator ?: return null
        val props = props ?: return null
        if (!firstPageLoaded.isCompleted) return null
        val current = nav.currentLocator.value
        val revision = viewportLayoutRevision
        val viewport = measureViewportLocator(nav, current, revision) ?: return null
        val resource = viewport.href.removeFragment()
        val candidates = props.bookmarks.filter { it.locator.href.removeFragment().isEquivalent(resource) }
        if (candidates.isEmpty()) return BookmarkPage(viewport, emptyList())
        val coordinates = candidates.map { it.locator.locations.toJSON() }
        val textStart = viewport.locations.otherLocations["textStart"] as? Number
        val textEnd = viewport.locations.otherLocations["textEnd"] as? Number
        val result = nav.evaluateJavascript(
            """
            (function() {
                const scroller = document.scrollingElement;
                const scroll = ${props.scrollMode};
                const width = innerWidth, height = innerHeight;
                const offset = scroll ? scroller.scrollTop : Math.abs(scroller.scrollLeft);
                const extent = scroll ? height : width;
                const length = scroll ? scroller.scrollHeight : scroller.scrollWidth;
                const start = ${textStart}, end = ${textEnd};
                return ${JSONArray(coordinates)}.flatMap((bookmark, index) => {
                    const fragment = bookmark.fragments?.[0];
                    const element = fragment && document.getElementById(fragment);
                    if (element) {
                        // Narration locators may contain an estimated
                        // progression as well as an exact fragment.
                        return Array.from(element.getClientRects()).some((rect) =>
                            rect.width > 0 && rect.height > 0 &&
                            rect.right > 0 && rect.left < width &&
                            rect.bottom > 0 && rect.top < height
                        ) ? [index] : [];
                    }
                    if (start !== null && end !== null && typeof bookmark.textStart === "number") {
                        return bookmark.textStart >= start && bookmark.textStart < end ? [index] : [];
                    }
                    const point = (bookmark.progression ?? 0) * length;
                    return point >= offset - 1 && (point < offset + extent || length <= extent)
                        ? [index] : [];
                });
            })();
            """.trimIndent()
        ) ?: return null
        if (navigator !== nav || viewportLayoutRevision != revision ||
            nav.currentLocator.value != current || this.props?.bookmarks != props.bookmarks
        ) return null
        val indices = Json.decodeFromString<List<Int>>(result)
        return BookmarkPage(viewport, indices.map { candidates[it].id })
    }

    suspend fun getBookmarkPage(): Map<String, Any>? {
        val current = props ?: return null
        val page = readBookmarkPage() ?: return null
        val result = mapOf("locator" to page.locator.toJSON().toMap(), "activeBookmarkIds" to page.ids)
        val fragment = page.locator.locations.fragments.firstOrNull()
        if (!current.narrationEnabled || page.ids.isNotEmpty() || fragment == null) return result

        // The WebView's progression depends on pagination. Use the same
        // content position as narration for the first sentence actually visible.
        val progress = withContext(Dispatchers.IO) {
            BookService.buildFragmentLocator(current.bookUuid, page.locator.href, fragment)
                .locations.totalProgression
        } ?: return result
        return result + ("narrationTotalProgression" to progress)
    }

    private fun updateBookmarkPage() {
        bookmarkPageJob?.cancel()
        bookmarkPageJob = activity?.lifecycleScope?.launch {
            // Empty lists need no viewport measurement.
            val ids = if (props?.bookmarks.isNullOrEmpty()) emptyList() else
                readBookmarkPage()?.ids ?: return@launch
            onBookmarkPageChanged(mapOf("activeBookmarkIds" to ids))
        }
    }

    private fun cancelReferenceNavigation() {
        referenceNavigationGeneration += 1
        referenceNavigationJob?.cancel()
        referenceNavigationJob = null
        referenceNavigationResult?.complete(false)
        referenceNavigationResult = null
    }

    suspend fun navigateAndroidPassage(locator: Locator, mode: String, markMention: Boolean): Boolean {
        if (mode == "here") {
            // This is a visibility check, not a jump. Do not discard a scroll
            // that started after the tap while the player was resolving it.
            val nav = navigator ?: return false
            val revision = displayedLocatorRevision
            val viewport = narrationViewportRelation(nav, locator)
            return viewport.relation == "visible" && navigator === nav && isAttachedToWindow &&
                revision == displayedLocatorRevision &&
                nav.currentLocator.value.href.removeFragment().isEquivalent(locator.href.removeFragment())
        }
        val target = if (mode == "live") liveNarration()?.locator ?: return false else locator
        cancelResizeRestore()
        detachedResizeAnchor = null
        if (props?.narrationEnabled == true) cancelNarrationMovement()
        beginProgrammaticMove()
        val arrived = navigateToReference(
            target,
            markMention = markMention,
            clearMention = !markMention,
        )
        if (arrived && mode != "reference") {
            narrationDetached = false
            narrationDirection = null
            finishNarrationProtection()
            refreshCue()
        }
        return arrived
    }

    suspend fun findNarrationSentence(
        selection: Boolean,
        highlight: Locator? = null,
        chapter: Locator? = null,
    ): Locator? {
        val nav = navigator ?: return null
        val bookUuid = props?.bookUuid ?: return null
        val viewport = if (chapter != null) referenceViewport ?: return null else nav.currentLocator.value
        if (highlight != null && !highlight.href.removeFragment().isEquivalent(viewport.href.removeFragment())) {
            return null
        }
        val resource = viewport.copy(href = viewport.href.removeFragment())
        val fragments = BookService.getFragments(bookUuid, resource)
        if (fragments.isEmpty()) return null
        val fragment = nav.evaluateJavascript("""
            (function() {
                const ids = ${JSONArray(fragments.map { it.fragmentId })};
                if (!${selection}) {
                    const anchorId = ${chapter?.let { it.locations.fragments.firstOrNull() ?: it.href.fragment }?.let(JSONObject::quote) ?: "null"};
                    const anchor = anchorId && document.getElementById(anchorId);
                    let firstAfterAnchor = null;
                    for (const id of ids) {
                        const el = document.getElementById(id);
                        if (!el || (anchor && anchor !== el && !el.contains(anchor) &&
                            !(anchor.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING))) continue;
                        firstAfterAnchor ??= id;
                        if (Array.from(el.getClientRects()).some(rect =>
                            rect.width > 0 && rect.height > 0 && rect.right > 0 &&
                            rect.left < innerWidth && rect.bottom > 0 && rect.top < innerHeight
                        )) return id;
                    }
                    return ${chapter != null} ? firstAfterAnchor : null;
                }

                const highlight = ${highlight?.toJSON() ?: "null"};
                let node, range;
                if (highlight) {
                    const locations = highlight.locations || {};
                    const start = locations.domRange?.start;
                    node = start?.cssSelector ? document.querySelector(start.cssSelector) :
                        locations.fragments?.[0] ? document.getElementById(locations.fragments[0]) : null;
                    if (!node && Number.isInteger(locations.textStart)) {
                        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
                        let offset = locations.textStart;
                        search: for (let current = walker.nextNode(); current; current = walker.nextNode()) {
                            for (let i = 0; i < current.length; i++) {
                                if (!/\s/.test(current.textContent[i]) && offset-- === 0) {
                                    node = current;
                                    break search;
                                }
                            }
                        }
                    }
                } else {
                    const selected = document.getSelection();
                    if (!selected?.rangeCount || selected.isCollapsed) return null;
                    range = selected.getRangeAt(0);
                    node = range.startContainer;
                    if (node.nodeType === Node.ELEMENT_NODE) {
                        node = node.childNodes[range.startOffset] || node;
                    }
                }
                for (let el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
                    el; el = el.parentElement) {
                    if (el.id && ids.includes(el.id)) return el.id;
                }
                return range ? ids.find(id => {
                    const el = document.getElementById(id);
                    return el && range.intersectsNode(el);
                }) || null : null;
            })();
        """.trimIndent())?.let { Json.decodeFromString<String?>(it) } ?: return null
        if (navigator !== nav || (chapter == null &&
            !nav.currentLocator.value.href.removeFragment().isEquivalent(resource.href))
        ) return null
        return BookService.buildFragmentLocator(bookUuid, resource.href, fragment)
    }

    private suspend fun navigateToReference(
        locator: Locator,
        markMention: Boolean = false,
        clearMention: Boolean = false,
        restoreViewport: Boolean = false,
    ): Boolean {
        cancelReferenceNavigation()
        beginProgrammaticMove()
        val nav = navigator ?: return false
        val scope = activity?.lifecycleScope ?: return false
        val publication = BookService.getPublication(props?.bookUuid ?: return false) ?: return false
        val resource = publication.readingOrder.firstOrNull {
            it.url().removeFragment().isEquivalent(locator.href.removeFragment())
        } ?: return false

        val fragments = locator.locations.fragments.ifEmpty {
            locator.href.fragment?.let { listOf(it) } ?: emptyList()
        }
        val target = locator.copy(
            href = resource.url().removeFragment(),
            locations = locator.locations.copy(fragments = fragments),
        )
        // A bare TOC resource means its beginning, not any page in that chapter.
        val progression = target.locations.progression ?: if (
            fragments.isEmpty() &&
            target.locations.position == null &&
            target.locations.totalProgression == null &&
            target.locations.otherLocations.isEmpty() &&
            target.text.highlight.isNullOrBlank()
        ) 0.0 else null
        // Fixed-layout resources are single pages; Readium doesn't expose their
        // web view to evaluateJavascript. Confirm the page via pagination instead.
        val resources = publication.readingOrder.map { it.url().removeFragment().toString() }
        val reflowable = publication.metadata.presentation.layout != EpubLayout.FIXED
        val script = if (reflowable) referenceVisibilityScript(target, resources, progression, false) else null
        val arrivalScript = if (reflowable) referenceVisibilityScript(target, resources, progression, true) else null
        val generation = referenceNavigationGeneration
        val result = CompletableDeferred<Boolean>()
        referenceNavigationResult = result

        suspend fun arrive() {
            if (markMention) {
                val quote = if (script != null && fragments.isEmpty() && (!target.text.highlight.isNullOrBlank() ||
                        target.locations.otherLocations["searchMatchLength"] is Number)) {
                    val exactQuote = nav.evaluateJavascript(
                        referenceVisibilityScript(target, resources, progression, allowScroll = false, quoteContext = true),
                    )
                    if (exactQuote?.startsWith("{") == true) JSONObject(exactQuote) else null
                } else null
                // Another navigation may supersede this one while the WebView resolves the quote.
                if (generation != referenceNavigationGeneration || navigator !== nav) return
                val range = quote?.optJSONObject("domRange")?.toMap()
                val marked = if (quote == null) target else target.copy(
                    locations = if (range == null) target.locations else target.locations.copy(
                        otherLocations = target.locations.otherLocations + ("domRange" to range),
                    ),
                    text = target.text.copy(
                        highlight = quote.getString("highlight"),
                        before = quote.getString("before"),
                        after = quote.getString("after"),
                    ),
                )
                if (fragments.isNotEmpty() || !marked.text.highlight.isNullOrBlank()) {
                    val darkPage = android.graphics.Color.luminance(props!!.background) < 0.4
                    val accent = if (darkPage) 0xffc5a9ff.toInt() else 0xff7544d5.toInt()
                    val decoration = Decoration("mention-$generation", marked, Decoration.Style.Underline(accent))
                    showXrayMention(nav, XrayMention(decoration, script))
                }
            } else if (clearMention && xrayMention != null) {
                showXrayMention(nav, null)
            }
            if (!restoreViewport) referenceViewport = locator
            result.complete(true)
        }
        // Readium's JavaScript suspension is not necessarily cancellable. Keep
        // it outside the awaiting coroutine so the timeout can always settle.
        referenceNavigationJob = scope.launch {
            try {
                firstPageLoaded.await()
                while (isActive && generation == referenceNavigationGeneration && navigator === nav &&
                    (!isAttachedToWindow || !nav.isResumed || nav.view?.isShown != true)) {
                    delay(16)
                }
                if (!isActive || generation != referenceNavigationGeneration || navigator !== nav) return@launch
                if (restoreViewport && narrationIsProtected()) return@launch
                val alreadyInResource = displayedLocator?.href?.removeFragment()?.isEquivalent(target.href) == true
                if (alreadyInResource && isReferenceVisible(nav, target, script)) {
                    arrive()
                    return@launch
                }
                if (!isActive || generation != referenceNavigationGeneration || navigator !== nav) return@launch
                if (restoreViewport && narrationIsProtected()) return@launch
                beginProgrammaticMove()
                val previousRevision = displayedLocatorRevision
                if (!nav.go(target, animated = false)) return@launch
                while (isActive && generation == referenceNavigationGeneration && navigator === nav) {
                    if (restoreViewport && narrationIsProtected()) return@launch
                    if (isReferenceVisible(nav, target, arrivalScript, previousRevision)) {
                        arrive()
                        return@launch
                    }
                    delay(50)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w("StorytellerReference", "Could not confirm reference navigation", e)
            } finally {
                result.complete(false)
            }
        }
        return try {
            withTimeoutOrNull(8_000) { result.await() } ?: false
        } finally {
            if (generation == referenceNavigationGeneration) cancelReferenceNavigation()
        }
    }

    private suspend fun isReferenceVisible(
        nav: EpubNavigatorFragment,
        target: Locator,
        script: String?,
        afterRevision: Long? = null,
    ): Boolean {
        if (script != null) {
            // Evaluate in the current reflowable page. Verify what actually
            // rendered even if Readium has not emitted pagination yet.
            val raw = nav.evaluateJavascript(script) ?: return false
            return isAttachedToWindow && navigator === nav && raw == "true"
        }
        val displayed = displayedLocator ?: return false
        return displayed.href.removeFragment().isEquivalent(target.href) &&
            (target.text.highlight.isNullOrBlank() || target.locations.otherLocations["searchMatchLength"] is Number) &&
            (afterRevision == null || displayedLocatorRevision > afterRevision)
    }

    private fun referenceVisibilityScript(
        target: Locator,
        resources: List<String>,
        progression: Double?,
        allowScroll: Boolean,
        quoteContext: Boolean = false,
    ): String = """
        (function() {
            const target = ${target.toJSON()};
            const resources = ${JSONArray(resources)};
            const progression = ${progression ?: "null"};
            const width = window.innerWidth, height = window.innerHeight;
            if (!document.body || document.readyState !== "complete" || width <= 0 || height <= 0) return null;
            const path = (href) => decodeURIComponent(new URL(href, "https://reference.invalid/").pathname);
            const current = path(window.location.href);
            // Longest matching reading-order path disambiguates resources such
            // as chapter.xhtml and appendix/chapter.xhtml under the server root.
            let resource = null;
            for (const href of resources) {
                const candidate = path(href);
                if ((current === candidate || current.endsWith(candidate)) &&
                    (!resource || candidate.length > resource.length)) resource = candidate;
            }
            if (resource !== path(target.href)) return null;
            const visible = (rect) => !!rect && rect.width > 0 && rect.height > 0 &&
                rect.right > 0 && rect.left < width && rect.bottom > 0 && rect.top < height;
            const isRendered = (element) => {
                if (!element) return false;
                for (let node = element; node; node = node.parentElement) {
                    const style = getComputedStyle(node);
                    if (style.display === "none" || style.visibility === "hidden" ||
                        style.visibility === "collapse" || Number(style.opacity) === 0) return false;
                }
                return true;
            };
            const scroller = document.scrollingElement || document.documentElement;
            const scrollMode = ${props?.scrollMode == true};
            const reveal = (rect) => {
                if (visible(rect)) return true;
                if (!rect || !${allowScroll}) return false;
                if (scrollMode) {
                    scroller.scrollTop += rect.top;
                } else {
                    scroller.scrollLeft = Math.floor((scroller.scrollLeft + rect.left) / width) * width;
                }
                return false;
            };
            const characterVisible = (node, offset) => {
                if (!node || offset < 0 || offset >= node.length || !isRendered(node.parentElement)) return false;
                const range = document.createRange();
                range.setStart(node, offset);
                range.setEnd(node, offset + 1);
                return reveal(range.getClientRects()[0]);
            };
            const elementVisible = (element) => {
                if (!isRendered(element)) return false;
                const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
                for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                    if (!isRendered(node.parentElement)) continue;
                    const offset = node.textContent.search(/\S/);
                    if (offset < 0) continue;
                    const range = document.createRange();
                    range.setStart(node, offset);
                    range.setEnd(node, offset + 1);
                    const rect = range.getClientRects()[0];
                    if (rect) return reveal(rect);
                }
                // Empty named anchors still have a meaningful start position.
                const rect = element.getClientRects()[0] || { left: -1, top: -1 };
                return rect.left >= 0 && rect.left < width && rect.top >= 0 && rect.top < height;
            };
            const locations = target.locations || {};
            const fragment = (locations.fragments || [])[0];
            if (fragment) {
                const element = document.getElementById(fragment) ||
                    document.getElementsByName(fragment)[0];
                return elementVisible(element);
            }
            if (locations.domRange) {
                const start = locations.domRange.start;
                const element = start && document.querySelector(start.cssSelector);
                if (!element) return false;
                if (start.textNodeIndex === -1) return elementVisible(element);
                const nodes = Array.from(element.childNodes).filter((node) => node.nodeType === Node.TEXT_NODE);
                return characterVisible(nodes[start.textNodeIndex], start.charOffset || 0);
            }
            const quote = target.text?.highlight?.replace(/\s+/g, "") || "";
            const matchLength = locations.searchMatchLength || quote.length;
            if (Number.isInteger(locations.textStart) || quote) {
                let offset = locations.textStart;
                const rawText = (${quoteContext} || !Number.isInteger(offset))
                    ? document.body.textContent || "" : "";
                if (!Number.isInteger(offset)) {
                    const text = rawText.replace(/\s+/g, "");
                    offset = text.indexOf(quote);
                    if (offset < 0) return false;
                    // Disambiguate identical sentences by the indexed chapter position.
                    const expected = (progression || 0) * text.length;
                    for (let next = text.indexOf(quote, offset + 1); next !== -1;
                        next = text.indexOf(quote, next + 1)) {
                        if (Math.abs(next - expected) >= Math.abs(offset - expected)) break;
                        offset = next;
                    }
                }
                if (${quoteContext} && matchLength > 0) {
                    // Match Readium's text-quote anchor against the actual
                    // surrounding text when the same sentence occurs twice.
                    let start = -1;
                    let remaining = matchLength;
                    for (let index = 0; index < rawText.length; index++) {
                        if (/\s/.test(rawText[index]) || offset-- > 0) continue;
                        if (start === -1) start = index;
                        if (--remaining === 0) {
                            const end = index + 1;
                            let domRange;
                            if (locations.searchMatchLength) {
                                const endpoint = (node, charOffset) => {
                                    let selector = "body";
                                    const path = [];
                                    for (let el = node.parentElement; el && el !== document.body; el = el.parentElement) {
                                        path.unshift(`:nth-child(${'$'}{Array.prototype.indexOf.call(el.parentElement.children, el) + 1})`);
                                    }
                                    if (path.length) selector += ">" + path.join(">");
                                    const nodes = Array.from(node.parentElement.childNodes)
                                        .filter((child) => child.nodeType === Node.TEXT_NODE);
                                    return { cssSelector: selector, textNodeIndex: nodes.indexOf(node), charOffset };
                                };
                                let consumed = 0, from;
                                const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
                                for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                                    const through = consumed + node.length;
                                    if (!from && start < through) from = endpoint(node, start - consumed);
                                    if (from && end <= through) {
                                        domRange = { start: from, end: endpoint(node, end - consumed) };
                                        break;
                                    }
                                    consumed = through;
                                }
                            }
                            return {
                                highlight: rawText.slice(start, end),
                                before: rawText.slice(Math.max(0, start - 96), start),
                                after: rawText.slice(end, end + 96),
                                domRange,
                            };
                        }
                    }
                    return null;
                }
                const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
                for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                    for (let index = 0; index < node.length; index++) {
                        if (/\s/.test(node.textContent[index])) continue;
                        if (offset-- === 0) return characterVisible(node, index);
                    }
                }
                return false;
            }
            if (progression !== null) {
                const position = scrollMode ? scroller.scrollTop : Math.abs(scroller.scrollLeft);
                const length = scrollMode ? scroller.scrollHeight : scroller.scrollWidth;
                const extent = scrollMode ? height : width;
                const expected = progression * length;
                return expected + 1 >= position &&
                    (expected < position + extent || progression === 1 && position + extent >= length - 1);
            }
            if (locations.cssSelector) {
                return elementVisible(document.querySelector(locations.cssSelector));
            }
            return false;
        })();
    """.trimIndent()

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        if (oldw == 0 || oldh == 0 || navigator == null) return
        if (props?.narrationEnabled == true) refreshCue()
        restoreAfterReflow()
    }

    private fun restoreAfterReflow() {
        viewportLayoutRevision += 1
        if (narrationDetached && props?.narrationEnabled == true) {
            // Do not interrupt an explicit jump, but let a new size supersede
            // an in-flight restore of the same detached viewport.
            if (referenceNavigationJob?.isActive == true && resizeRestoreJob?.isActive != true) return
            if (detachedResizeAnchor == null) {
                val visible = readingAnchor ?: navigator?.currentLocator?.value ?: return
                detachedResizeAnchor = if (visible.locations.otherLocations["textStart"] is Number) {
                    // Prefer the first visible character over the first fully
                    // visible sentence; the current page can start mid-sentence.
                    visible.copy(locations = visible.locations.copy(fragments = emptyList()))
                } else visible
            }
            resizeRestoreJob?.cancel()
            resizeRestoreJob = null
            detachedResizePending = true
            cancelNarrationMovement()
            restoreDetachedViewport()
            return
        }
        if (referenceNavigationJob?.isActive == true && resizeRestoreJob?.isActive != true) return
        val current = props ?: return
        val nav = navigator ?: return
        val page = nav.currentLocator.value
        val target = readingAnchor?.takeIf { it.href.isEquivalent(page.href) } ?: current.locator
            ?.takeIf { it.href.isEquivalent(page.href) } ?: page
        resizeRestoreJob?.cancel()
        if (current.narrationEnabled) cancelNarrationMovement()
        resizeRestoreJob = activity?.lifecycleScope?.launch {
            // Let the web view finish re-paginating; locator changes in the
            // meantime describe the half-laid-out page and are not emitted.
            delay(RESIZE_SETTLE_MS)
            // A settings sheet can temporarily own focus while the page reflows.
            if (!hasWindowFocus()) {
                val focus = CompletableDeferred<Unit>()
                reflowFocus = focus
                try {
                    focus.await()
                } finally {
                    if (reflowFocus === focus) reflowFocus = null
                }
            }
            if (navigator !== nav || hasPendingReaderMovement() || touchInProgress) return@launch
            if (current.narrationEnabled && narrationIsProtected()) return@launch
            if (props?.isPlaying != true || liveNarration()?.playing != true ||
                !current.narrationEnabled || props?.narrationNavigationHeld == true
            ) {
                navigateToReference(target, restoreViewport = true)
            }
            if (!isActive || navigator !== nav) return@launch
            resizeRestoreJob = null
            if (current.narrationEnabled) {
                refreshCue()
                narrationNeedsUpdate = true
            }
            onLocatorChanged(nav.currentLocator.value)
        }
    }

    private fun restoreDetachedViewport() {
        if (!detachedResizePending || resizeRestoreJob?.isActive == true ||
            narrationIsProtected() || touchInProgress || hasPendingReaderMovement()
        ) return
        val target = detachedResizeAnchor ?: return
        val nav = navigator ?: return
        resizeRestoreJob = activity?.lifecycleScope?.launch {
            delay(RESIZE_SETTLE_MS)
            if (narrationIsProtected() || touchInProgress || hasPendingReaderMovement()) {
                resizeRestoreJob = null
                return@launch
            }
            val arrived = navigateToReference(target, restoreViewport = true)
            resizeRestoreJob = null
            if (!arrived && narrationIsProtected()) return@launch
            detachedResizePending = false
            if (navigator === nav &&
                nav.currentLocator.value.href.removeFragment().isEquivalent(target.href.removeFragment())
            ) onLocatorChanged(nav.currentLocator.value)
        }
    }

    fun go(locator: Locator, scrollAfterNavigation: Boolean = false) {
        val nav = navigator ?: return
        beginProgrammaticMove()
        if (locator.href != nav.currentLocator.value.href) {
            changingResource = true
        }
        nav.go(locator, true)
        val activity: FragmentActivity? = appContext.currentActivity as FragmentActivity?
        if (scrollAfterNavigation) {
            activity?.lifecycleScope?.launch {
                if (props?.narrationEnabled == true &&
                    (narrationIsProtected() || hasPendingReaderMovement() || touchInProgress)
                ) return@launch
                scrollFragmentIntoView(locator)
            }
        }
    }

    private suspend fun scrollFragmentIntoView(locator: Locator) {
        val id = locator.locations.fragments.firstOrNull() ?: return
        navigator?.evaluateJavascript(
            """
            (function() {
                if (!globalThis.storyteller || !storyteller.scrollElementIntoView) return false;
                if (!(${matchesDocument(locator)}) || !document.getSelection().isCollapsed) return false;
                const element = document.getElementById(${JSONObject.quote(id)});
                return storyteller.scrollElementIntoView(element);
            })();
            """.trimIndent()
        )
    }

    private suspend fun isAtScrollBoundary(end: Boolean): Boolean {
        val result = navigator?.evaluateJavascript(
            """
            (function() {
                const scroller = document.scrollingElement || document.documentElement;
                const viewportHeight = window.innerHeight;
                const maxScrollTop = Math.max(0, scroller.scrollHeight - viewportHeight);
                const tolerance = 1;

                return ${if (end) {
                    "scroller.scrollTop >= maxScrollTop - tolerance"
                } else {
                    "scroller.scrollTop <= tolerance"
                }};
            })();
            """.trimIndent()
        ) ?: return false

        return Json.decodeFromString<Boolean?>(result) ?: false
    }

    private fun handleScrollModeEdgeTap(goForward: Boolean) {
        readerTurnedPage()
        activity?.lifecycleScope?.launch {
            if (isAtScrollBoundary(end = goForward)) {
                val navigator = navigator ?: return@launch
                if (goForward) {
                    scrollModeChapterNavigator.goForward(navigator, animated = true)
                } else {
                    scrollModeChapterNavigator.goBackward(navigator, animated = true)
                }
            } else {
                scrollCurrentResource(goForward = goForward)
            }
        }
    }

    private suspend fun scrollCurrentResource(goForward: Boolean): Boolean {
        val direction = if (goForward) 1 else -1
        val result = navigator?.evaluateJavascript(
            """
            (function() {
                const scroller = document.scrollingElement || document.documentElement;
                const viewportHeight = window.innerHeight;
                const maxScrollTop = Math.max(0, scroller.scrollHeight - viewportHeight);
                const delta = Math.max(96, viewportHeight * 0.65) * $direction;
                const targetScrollTop = Math.min(maxScrollTop, Math.max(0, scroller.scrollTop + delta));

                if (Math.abs(targetScrollTop - scroller.scrollTop) < 1) return false;

                try {
                    scroller.scrollTo({ top: targetScrollTop, behavior: 'smooth' });
                } catch (_) {
                    scroller.scrollTop = targetScrollTop;
                }

                return true;
            })();
            """.trimIndent()
        ) ?: return false

        return Json.decodeFromString<Boolean?>(result) ?: false
    }

    private suspend fun isScrollProgressionVisible(progression: Double): Boolean? {
        val result = navigator?.evaluateJavascript(
            """
            (function() {
                const scroller = document.scrollingElement || document.documentElement;
                const viewportHeight = window.innerHeight;
                const visibleTopProgression = scroller.scrollHeight > 0
                    ? scroller.scrollTop / scroller.scrollHeight
                    : 0;
                const visibleBottomProgression = scroller.scrollHeight > 0
                    ? (scroller.scrollTop + viewportHeight) / scroller.scrollHeight
                    : 1;

                return $progression >= visibleTopProgression &&
                    $progression <= visibleBottomProgression;
            })();
            """.trimIndent()
        ) ?: return null

        return Json.decodeFromString<Boolean?>(result)
    }

    private suspend fun isPagedProgressionVisible(
        currentLocator: Locator,
        progression: Double
    ): Boolean? {
        val result = navigator?.evaluateJavascript(
            """
            (function() {
                const width = Android.getViewportWidth();
                const pageWidth = width / window.devicePixelRatio;

                function snapOffset(offset) {
                    const value = offset + 1;
                    return value - (value % pageWidth);
                }

                const documentWidth = document.scrollingElement.scrollWidth;
                const currentPageStart = snapOffset(documentWidth * ${currentLocator.locations.progression});
                const currentPageEnd = currentPageStart + pageWidth;
                return $progression * documentWidth >= currentPageStart &&
                    $progression * documentWidth < currentPageEnd;
            })();
            """.trimIndent()
        ) ?: return null

        return Json.decodeFromString<Boolean?>(result)
    }

    suspend fun getFragmentPageProportion(fragmentId: String): Map<String, Any>? {
        val nav = navigator ?: return null

        val result = nav.evaluateJavascript("""
            (function() {
                return globalThis.storyteller?.getFragmentPageProportion?.(${JSONObject.quote(fragmentId)});
            })();
        """.trimIndent()) ?: return null

        return try {
            val json = JSONObject(result)
            mapOf(
                "crossesPage" to json.getBoolean("crossesPage"),
                "proportionOnCurrentPage" to json.getDouble("proportionOnCurrentPage")
            )
        } catch (e: Exception) {
            null
        }
    }

    private fun schedulePagedClipChanged(narration: NarrationSnapshot) {
        val locator = narration.locator
        val fragmentId = locator.locations.fragments.firstOrNull() ?: return
        val player = player ?: return
        val nav = navigator ?: return
        val scope = activity?.lifecycleScope ?: return
        pageCrossingJob?.cancel()
        pageCrossingJob = scope.launch {
            val result = getFragmentPageProportion(fragmentId) ?: return@launch
            val proportion = result["proportionOnCurrentPage"] as? Double ?: return@launch
            if (!isActive || !canFollowNarration() || result["crossesPage"] != true ||
                proportion <= 0 || proportion >= 1
            ) return@launch
            if (liveNarration() !== narration) return@launch
            player.scheduleClipEvent(narration, proportion) {
                scope.launch {
                    if (navigator !== nav || props?.scrollMode != false || !canFollowNarration() ||
                        liveNarration() !== narration ||
                        narrationViewportRelation(nav, locator).relation != "visible"
                    ) return@launch
                    val recheck = getFragmentPageProportion(fragmentId)
                    if (canFollowNarration() && liveNarration() === narration &&
                        recheck?.get("crossesPage") == true &&
                        ((recheck["proportionOnCurrentPage"] as? Double) ?: 0.0) > 0
                    ) {
                        beginProgrammaticMove()
                        nav.goForward(animated = false)
                    }
                }
            }
        }
    }

    override fun onDecorationActivated(event: DecorableNavigator.OnActivatedEvent): Boolean {
        val rect = event.rect ?: return false
        val x = ceil(rect.centerX() / this.resources.displayMetrics.density).toInt()
        val y = ceil(rect.top / this.resources.displayMetrics.density).toInt() - 16
        this.onHighlightTap(mapOf("decoration" to event.decoration.id, "x" to x, "y" to y))
        return true
    }

    fun decorateHighlights() {
        val decorations = props!!.highlights.map {
            val style = Decoration.Style.Highlight(it.color, isActive = true)
            return@map Decoration(
                id = it.id,
                locator = it.locator,
                style = style
            )
        }

        val activity: FragmentActivity? = appContext.currentActivity as FragmentActivity?
        activity?.lifecycleScope?.launch {
            navigator?.applyDecorations(decorations, group = "highlights")
        }
    }

    private fun showXrayMention(nav: EpubNavigatorFragment, mention: XrayMention?) {
        xrayMention = mention
        xrayDecorationJob?.cancel()
        xrayDecorationJob = activity?.lifecycleScope?.launch {
            if (navigator === nav) {
                val decorations = if (mention == null) emptyList() else listOf(mention.decoration)
                nav.applyDecorations(decorations, XRAY_MENTION_GROUP)
            }
        }
    }

    private suspend fun clearXrayMentionIfOffPage(viewport: Locator) {
        val mention = xrayMention ?: return
        val nav = navigator ?: return
        val visibility = mention.visibilityScript?.let { nav.evaluateJavascript(it) }
        val changedResource =
            !viewport.href.removeFragment().isEquivalent(mention.decoration.locator.href)
        if (navigator === nav && xrayMention === mention &&
            (visibility == "false" || (changedResource && visibility != "true"))
        ) showXrayMention(nav, null)
    }

    // Match Readium 3.1.2's WebViewServer base for packaged books. The pager can
    // change documents before currentLocator changes; IDs repeat across chapters.
    private fun matchesDocument(locator: Locator): String {
        val url = publicationBase?.resolve(locator.href.removeFragment()) ?: return "false"
        return "location.href.split('#')[0] === new URL(${JSONObject.quote(url.toString())}).href"
    }

    private fun refreshCue() {
        cueJob?.cancel()
        val nav = navigator ?: return
        val state = props ?: return
        if (state.cueScript.isEmpty()) return
        val snapshot = liveNarration()
        val playing = state.isPlaying && snapshot?.playing == true
        cueDetached = narrationDetached
        val cue = if (playing) snapshot else player?.pausedCue?.takeIf {
            it.bookUuid == state.bookUuid && it.queueId == snapshot?.queueId
        } ?: snapshot
        val locator = cue?.locator?.takeIf {
            state.narrationEnabled && !state.narrationNavigationHeld &&
                (playing || state.readingStyle.keepPaused)
        }
        val fragment = locator?.locations?.fragments?.firstOrNull()
        fun rgb(color: Int) = "#%06x".format(color and 0xffffff)
        val config = JSONObject()
            .put("style", state.readaloudDecoratorStyle)
            .put("color", rgb(state.readaloudColor))
            .put("intensity", state.readingStyle.intensity)
            .put("focus", if (narrationDetached) 0.0 else state.readingStyle.focus)
            .put("foreground", rgb(state.foreground))
            .put("background", rgb(state.background))
        val id = if (locator != null && fragment != null) {
            "${matchesDocument(locator)} ? ${JSONObject.quote(fragment)} : null"
        } else "null"
        val top = state.readingStyle.sheetTop
        if (top != null && height > 0 && !narrationDetached && fragment != null) {
            val origin = IntArray(2)
            getLocationInWindow(origin)
            val available = (top - 8) * resources.displayMetrics.density - origin[1]
            config.put("visibleHeight", (available / height).coerceIn(0.0, 1.0))
        } else {
            nav.view?.translationY = 0f
        }
        cueJob = activity?.lifecycleScope?.launch {
            val lift = nav.evaluateJavascript("(${state.cueScript})($id, $playing, $config)")
            if (top != null && isActive && navigator === nav) {
                nav.view?.translationY = -(lift?.toFloatOrNull() ?: 0f).coerceIn(0f, 1f) * height
            }
        }
    }

    private val sentenceTapScript = """
        ((onDoubleTap) => {
            if (storyteller.sentenceTaps) return;
            const delay = 350;
            const radius = 24; // CSS pixels
            let touch = null;
            let pending = null;
            let recognized = null;

            const current = (start) => start.href === location.href &&
                start.scrollX === scrollX && start.scrollY === scrollY &&
                start.width === innerWidth && start.height === innerHeight &&
                document.getSelection().isCollapsed;
            const clearPending = () => {
                if (pending) clearTimeout(pending.timer);
                pending = null;
            };
            const cancel = () => {
                touch = null;
                recognized = null;
                clearPending();
            };
            const forward = () => {
                const tap = pending;
                clearPending();
                if (tap.element.isConnected && current(tap.start)) {
                    tap.element.parentElement.dispatchEvent(tap.click);
                }
            };
            document.addEventListener("touchstart", (event) => {
                if (event.touches.length !== 1 || !document.getSelection().isCollapsed) {
                    cancel();
                    return;
                }
                touch = {
                    href: location.href, scrollX, scrollY, width: innerWidth, height: innerHeight,
                    time: event.timeStamp, identifier: event.touches[0].identifier,
                };
            }, { capture: true, passive: true });
            document.addEventListener("touchend", (event) => {
                // An ordinary tap outside a narrated sentence breaks the pair.
                const start = touch;
                touch = null;
                if (!start || !current(start) || event.timeStamp - start.time >= delay) {
                    cancel();
                } else if (pending) {
                    if (pending.timer === null) forward();
                    else pending.canPair = false;
                }
            });
            for (const name of ["touchmove", "touchcancel", "scroll", "wheel", "resize", "pagehide", "hashchange", "blur"]) {
                window.addEventListener(name, cancel, { capture: true, passive: true });
            }
            document.addEventListener("visibilitychange", cancel);
            document.addEventListener("selectionchange", () => {
                if (!document.getSelection().isCollapsed) cancel();
            });

            const end = (event) => {
                const start = touch;
                touch = null;
                if (!start || !current(start) || event.changedTouches.length !== 1 ||
                    event.changedTouches[0].identifier !== start.identifier ||
                    event.timeStamp - start.time >= delay) {
                    cancel();
                    return;
                }

                const element = event.currentTarget;
                if (!storyteller.fragmentIds.includes(element.id)) return;
                const { clientX: x, clientY: y } = event.changedTouches[0];
                event.stopImmediatePropagation();
                event.preventDefault();

                if (pending && pending.canPair && current(pending.start) && pending.element === element &&
                    event.timeStamp - pending.time <= delay && Math.hypot(x - pending.x, y - pending.y) <= radius) {
                    clearPending();
                    const token = Math.random().toString(36).slice(2);
                    recognized = { token, start, element };
                    onDoubleTap(element.id, location.pathname, token);
                    return;
                }

                if (pending) forward();
                const click = new MouseEvent("click", {
                    bubbles: true, cancelable: true, composed: event.composed, clientX: x, clientY: y,
                    altKey: event.altKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey,
                });
                pending = { element, start, x, y, click, time: event.timeStamp, canPair: true,
                    timer: setTimeout(() => {
                        // Do not synthesize a click under a held second finger.
                        if (touch) pending.timer = null;
                        else forward();
                    }, delay) };
            };
            storyteller.sentenceTaps = {
                end,
                isCurrent: (token) => recognized?.token === token &&
                    recognized.element.isConnected && current(recognized.start),
            };
        })
    """.trimIndent()

    // Readium creates bridges for preloaded chapters, but evaluates JavaScript
    // only in the current chapter. Install its helpers when it becomes current.
    private suspend fun setupUserScript(locator: Locator) {
        val current = props ?: return
        val fragments = BookService.getFragments(current.bookUuid, locator)
        val jsFragmentsArray = JSONArray(fragments.map { it.fragmentId })
        navigator?.evaluateJavascript(
            """
            (() => {
                if (!(${matchesDocument(locator)})) return;
                globalThis.storyteller ??= {};
                $sentenceTapScript((fragment, resource, token) =>
                    storytellerAPI.handleDoubleTap(fragment, resource, token));
                if (${current.narrationEnabled} && !globalThis.storytellerTracksViewport) {
                    globalThis.storytellerTracksViewport = true;
                    const resource = window.location.pathname;
                    let readerScroll = false;
                    window.addEventListener('touchmove', () => { readerScroll = true; }, { passive: true });
                    window.addEventListener('wheel', () => { readerScroll = true; }, { passive: true });
                    window.addEventListener('scroll', () => {
                        storyteller.lastScrollAt = performance.now();
                        if (!readerScroll) return;
                        readerScroll = false;
                        storytellerAPI.onWebViewportScrolled(resource, false);
                    }, { passive: true });
                    window.addEventListener('scrollend', () => {
                        readerScroll = false;
                        storytellerAPI.onWebViewportScrolled(resource, true);
                    });
                }

                storyteller.observer ??= new IntersectionObserver((entries) => {
                    entries.forEach((entry) => {
                        if (entry.isIntersecting) {
                            entry.target.addEventListener('touchend', storyteller.sentenceTaps.end, { passive: false });
                        } else {
                            entry.target.removeEventListener('touchend', storyteller.sentenceTaps.end);
                        }
                    });
                }, { threshold: [0] });

                if (!storyteller.reportsSelection) {
                    storyteller.reportsSelection = true;
                    document.addEventListener('selectionchange', () => {
                        if (document.getSelection().isCollapsed) storytellerAPI.handleSelectionCleared();
                    });
                }

                storyteller.isEntirelyOnScreen = function isEntirelyOnScreen(element) {
                    const rects = element.getClientRects()
                    return Array.from(rects).every((rect) => {
                        const isVerticallyWithin = rect.bottom >= 0 && rect.top <= window.innerHeight;
                        const isHorizontallyWithin = rect.right >= 0 && rect.left <= window.innerWidth;
                        return isVerticallyWithin && isHorizontallyWithin;
                    });
                }

                storyteller.isFirstClientRectOnScreen = function isFirstClientRectOnScreen(element) {
                    if (!element) return false;

                    const rect = element.getClientRects()[0];
                    if (!rect) return false;

                    const isVerticallyWithin = rect.bottom >= 0 && rect.top <= window.innerHeight;
                    const isHorizontallyWithin = rect.right >= 0 && rect.left <= window.innerWidth;
                    return isVerticallyWithin && isHorizontallyWithin;
                }

                storyteller.scrollElementIntoView = function scrollElementIntoView(element) {
                    if (!element) return false;

                    const rects = Array.from(element.getClientRects())
                        .filter((rect) => rect.width > 0 && rect.height > 0);
                    if (rects.length === 0) return false;

                    const top = Math.min(...rects.map((rect) => rect.top));
                    const bottom = Math.max(...rects.map((rect) => rect.bottom));
                    const viewportHeight = window.innerHeight;
                    const viewportCenter = viewportHeight / 2;
                    const elementCenter = top + ((bottom - top) / 2);
                    const deadZone = Math.min(36, Math.max(16, viewportHeight * 0.04));
                    const delta = elementCenter - viewportCenter;

                    if (Math.abs(delta) < deadZone) return false;

                    const scroller = document.scrollingElement || document.documentElement;
                    const maxScrollTop = Math.max(0, scroller.scrollHeight - viewportHeight);
                    const targetScrollTop = Math.min(maxScrollTop, Math.max(0, scroller.scrollTop + delta));
                    if (Math.abs(targetScrollTop - scroller.scrollTop) < 1) return false;

                    scroller.scrollTo({ top: targetScrollTop, behavior: 'instant' });
                    return true;
                }

                storyteller.measureVisibleText = function measureVisibleText() {
                    try {
                        const body = document.body;
                        const width = window.innerWidth;
                        const height = window.innerHeight;
                        if (!body || width <= 2 || height <= 2 ||
                            typeof document.caretRangeFromPoint !== "function") return null;

                        if (storyteller.measuredTextBody !== body) {
                            const total = document.createRange();
                            total.selectNodeContents(body);
                            storyteller.measuredTextLength = total.toString().replace(/\s+/g, "").length;
                            storyteller.measuredTextBody = body;
                        }

                        let first = null;
                        let last = null;
                        const character = document.createRange();
                        function probe(x, y) {
                            const caret = document.caretRangeFromPoint(x, y);
                            if (!caret || !body.contains(caret.startContainer) ||
                                caret.startContainer.nodeType !== Node.TEXT_NODE) return;
                            const node = caret.startContainer;
                            const offset = caret.startOffset;
                            // Test the glyphs on both sides of the caret. A
                            // margin hit may return an offscreen column's caret.
                            for (let index = offset - 1; index <= offset; index++) {
                                if (index < 0 || index >= node.length) continue;
                                character.setStart(node, index);
                                character.setEnd(node, index + 1);
                                const rects = character.getClientRects();
                                let visible = false;
                                for (let i = 0; i < rects.length; i++) {
                                    const rect = rects[i];
                                    if (rect.width > 0 && rect.height > 0 &&
                                        rect.right > 0 && rect.left < width &&
                                        rect.bottom > 0 && rect.top < height) {
                                        visible = true;
                                        break;
                                    }
                                }
                                if (!visible) continue;
                                if (!first || character.compareBoundaryPoints(Range.START_TO_START, first) < 0) {
                                    first = character.cloneRange();
                                }
                                if (!last || character.compareBoundaryPoints(Range.END_TO_END, last) > 0) {
                                    last = character.cloneRange();
                                }
                            }
                        }

                        // Probe inward from every corner, not just the lower
                        // right of one column. DOM-order extrema include the
                        // last visible text in either page of a spread, and
                        // also work in scrolling or right-to-left layouts.
                        const xs = [1, width * 0.05, width * 0.15, width * 0.25, width * 0.4, width * 0.5];
                        const ys = [1, height * 0.02, height * 0.05, height * 0.1, height * 0.2, height * 0.35, height * 0.5];
                        for (const y of ys) {
                            for (const x of xs) {
                                probe(x, y);
                                probe(width - x, y);
                                probe(x, height - y);
                                probe(width - x, height - y);
                            }
                        }
                        if (!first || !last) return null;

                        const prefix = document.createRange();
                        prefix.selectNodeContents(body);
                        prefix.setEnd(first.startContainer, first.startOffset);
                        const textStart = prefix.toString().replace(/\s+/g, "").length;
                        prefix.setEnd(last.endContainer, last.endOffset);
                        const textEnd = prefix.toString().replace(/\s+/g, "").length;
                        return { textStart, textEnd, textLength: storyteller.measuredTextLength };
                    } catch (_) {
                        return null;
                    }
                }

                readium.findFirstVisibleLocator = function findFirstVisibleLocator() {
                    let firstVisibleFragmentId = null;

                    for (const fragmentId of storyteller.fragmentIds) {
                        const element = document.getElementById(fragmentId);
                        if (!element) continue;
                        if (storyteller.isEntirelyOnScreen(element)) {
                            firstVisibleFragmentId = fragmentId
                            break
                        }
                    }

                    const visibleText = storyteller.measureVisibleText();
                    if (firstVisibleFragmentId === null) {
                        return visibleText ? {
                            href: "#",
                            type: "application/xhtml+xml",
                            locations: visibleText,
                        } : null;
                    }

                    return {
                        href: "#",
                        type: "application/xhtml+xml",
                        locations: {
                            ...(visibleText || {}),
                            cssSelector: "#" + firstVisibleFragmentId,
                            fragments: [firstVisibleFragmentId]
                        },
                        text: {
                            highlight: document.getElementById(firstVisibleFragmentId).textContent,
                        },
                    };
                }

                storyteller.fragmentIds = $jsFragmentsArray;
                storyteller.fragmentIds.forEach((id) => {
                    const element = document.getElementById(id);
                    if (element) storyteller.observer.observe(element);
                });

                storyteller.getFragmentPageProportion = function getFragmentPageProportion(fragmentId) {
                    const element = document.getElementById(fragmentId);
                    if (!element) return null;

                    const rects = Array.from(element.getClientRects());
                    if (rects.length === 0) return null;

                    const viewportWidth = innerWidth;
                    const rtl = ${navigator?.overflow?.value?.readingProgression == ReadingProgression.RTL};
                    let visibleWidth = 0, earlierWidth = 0, laterWidth = 0, totalWidth = 0;
                    for (const rect of rects) {
                        const left = Math.max(0, Math.min(rect.right, 0) - rect.left);
                        const right = Math.max(0, rect.right - Math.max(rect.left, viewportWidth));
                        earlierWidth += rtl ? right : left;
                        laterWidth += rtl ? left : right;
                        totalWidth += rect.width;
                        visibleWidth += rect.width - left - right;
                    }
                    if (totalWidth === 0) return null;
                    return {
                        crossesPage: visibleWidth > 0 && laterWidth > 0,
                        proportionOnCurrentPage: (earlierWidth + visibleWidth) / totalWidth,
                    };
                };
            })();
            """.trimIndent()
        )
    }

    @JavascriptInterface
    fun handleDoubleTap(fragment: String, resourcePath: String, token: String) {
        activity?.lifecycleScope?.launch {
            val nav = navigator ?: return@launch
            val bookUuid = props?.bookUuid ?: return@launch
            val href = nav.currentLocator.value.href.removeFragment()
            val path = Uri.decode(resourcePath)
            // Readium serves publication paths under its own URL prefix. Match the
            // longest path so chapter.xhtml cannot stand in for extras/chapter.xhtml.
            val source = BookService.getPublication(bookUuid)?.readingOrder?.asSequence()
                ?.mapNotNull { link ->
                    val resource = link.url().removeFragment()
                    val suffix = Uri.parse(resource.toString()).path?.trimStart('/') ?: return@mapNotNull null
                    if (path.endsWith("/$suffix")) suffix.length to resource else null
                }?.maxByOrNull { it.first }?.second ?: return@launch
            if (!source.isEquivalent(href)) return@launch

            val locator = BookService.buildFragmentLocator(bookUuid, source, fragment)
            if (locator.locations.fragments.firstOrNull() != fragment) return@launch
            // A preloaded WebView can post a late message. Only the current view
            // can confirm this exact tap, and only while its viewport is unchanged.
            val revision = displayedLocatorRevision
            val confirmed = nav.evaluateJavascript(
                "globalThis.storyteller?.sentenceTaps?.isCurrent(${JSONObject.quote(token)}) === true"
            )
            if (confirmed == "true" && navigator === nav && props?.bookUuid == bookUuid &&
                revision == displayedLocatorRevision &&
                source.isEquivalent(nav.currentLocator.value.href.removeFragment())
            ) onDoubleTouch(locator.toJSON().toMap())
        }
    }

    fun holdSelection() {
        if (props?.narrationEnabled != true || selectionActive) return
        selectionActive = true
        if (props?.isPlaying == true || narrationDetached) protectNarration()
        cancelNarrationMovement()
    }

    @JavascriptInterface
    fun handleSelectionCleared() {
        post {
            onSelection(mapOf("cleared" to true))
            if (selectionActive) {
                selectionActive = false
                updateNarration()
            }
        }
    }

    private suspend fun onLocatorChanged(locator: Locator) {
        if (locator.href != fragmentResource || changingResource) {
            changingResource = false
            fragmentResource = locator.href
            setupUserScript(locator)
        }
        // Mid-resize pages are not the reader's place; the restore that
        // follows emits the real one.
        if (resizeRestoreJob?.isActive == true || detachedResizePending) return
        val movingFrom = readerResourceChangingFrom
        if (movingFrom != null) {
            if (locator.href == movingFrom) return
            readerResourceChangingFrom = null
        }
        readerScrollInProgress = false
        val origin = readerMovementOrigin
        if (origin != null && !isSameLocatorPosition(origin, locator)) {
            readerMovementOrigin = null
            readerMoved(locator)
        }

        emitCurrentLocator()
        updateBookmarkPage()
        clearXrayMentionIfOffPage(locator)
        if (narrationDetached || narrationNeedsUpdate) {
            updateNarration()
        } else if (canFollowNarration() && props?.scrollMode == false) {
            liveNarration()?.let { schedulePagedClipChanged(it) }
        }
    }

    @ExperimentalReadiumApi
    override fun onExternalLinkActivated(url: AbsoluteUrl) {
        val uri = Uri.parse(url.toString())
        if ((!uri.scheme.equals("http", ignoreCase = true) &&
                !uri.scheme.equals("https", ignoreCase = true)) || uri.host.isNullOrBlank()) return
        val hostActivity = activity ?: return
        try {
            hostActivity.startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(hostActivity, "No browser can open this link", Toast.LENGTH_SHORT).show()
        } catch (_: SecurityException) {
            Toast.makeText(hostActivity, "This link could not be opened", Toast.LENGTH_SHORT).show()
        }
    }

    override fun onPageLoaded() {
        injectCustomFonts()
        applyPageLayout()
        if (props?.narrationEnabled == true) refreshCue()

        if (!firstPageLoaded.isCompleted) {
            firstPageLoaded.complete(Unit)
        }
    }

    override fun onPageChanged(pageIndex: Int, totalPages: Int, locator: Locator) {
        if (props?.narrationEnabled == true &&
            (props?.scrollMode == false || displayedLocator?.href != locator.href)
        ) refreshCue()
        displayedLocator = locator
        displayedLocatorRevision += 1
    }

    override fun shouldFollowInternalLink(
        link: Link,
        context: HyperlinkNavigator.LinkContext?,
    ): Boolean =
        when (context) {
            is HyperlinkNavigator.FootnoteContext -> {
                onShowFootnote(mapOf("content" to context.noteContent))
                false
            }
            else -> {
                readerTurnedPage()
                true
            }
        }
}
