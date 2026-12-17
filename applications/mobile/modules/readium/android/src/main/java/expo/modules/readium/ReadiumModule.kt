@file:OptIn(InternalReadiumApi::class)

package expo.modules.readium

import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Build
import androidx.annotation.RequiresApi
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.net.URI
import java.net.URL
import java.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import org.readium.r2.navigator.preferences.FontFamily
import org.readium.r2.navigator.preferences.TextAlign
import org.readium.r2.shared.ExperimentalReadiumApi
import org.readium.r2.shared.InternalReadiumApi
import org.readium.r2.shared.extensions.toMap
import org.readium.r2.shared.publication.Link
import org.readium.r2.shared.publication.Locator
import org.readium.r2.shared.util.data.decodeString
import org.readium.r2.shared.util.data.readDecodeOrNull
import androidx.core.graphics.toColorInt
import org.readium.r2.shared.util.Url
import org.readium.r2.shared.util.fromEpubHref

class ReadiumModule : Module(), Listener {
    private lateinit var player: AudiobookPlayer
    private val bookMaps = BookMapReader()

    // Each module class must implement the definition function. The definition consists of
    // components
    // that describes the module's functionality and behavior.
    // See https://docs.expo.dev/modules/module-api for more details about available components.
    @RequiresApi(Build.VERSION_CODES.O)
    @OptIn(ExperimentalReadiumApi::class)
    override fun definition() = ModuleDefinition {
        player = AudiobookPlayer(appContext, this@ReadiumModule)

        // Sets the name of the module that JavaScript code will use to refer to the module. Takes a
        // string as an argument.
        // Can be inferred from module's class name, but it's recommended to set it explicitly for
        // clarity.
        // The module will be accessible from `requireNativeModule('Readium')` in JavaScript.
        Name("Readium")

        Events("clipChanged", "isPlayingChanged", "positionChanged", "sleepTimerExpired", "trackChanged")

        AsyncFunction("getBookMaps") Coroutine { bookUuid: String ->
            val context = requireNotNull(appContext.reactContext)
            withContext(Dispatchers.IO) { bookMaps.list(context, bookUuid) }
        }

        AsyncFunction("scanBookMap") Coroutine { uri: String ->
            val context = requireNotNull(appContext.reactContext)
            withContext(Dispatchers.Default) { bookMaps.scan(context, uri) }
        }

        AsyncFunction("openWikipediaSearch") Coroutine { query: String ->
            withContext(Dispatchers.Main) {
                val activity = appContext.currentActivity ?: return@withContext false
                val intent = Intent(Intent.ACTION_PROCESS_TEXT)
                    .setPackage("org.wikipedia")
                    .setType("text/plain")
                    .putExtra(Intent.EXTRA_PROCESS_TEXT, query)
                    .putExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true)

                try {
                    activity.startActivity(intent)
                    true
                } catch (_: ActivityNotFoundException) {
                    false
                } catch (_: SecurityException) {
                    false
                }
            }
        }

        // Media3 requires every read and command on the same looper that
        // creates the controller. Expo's async functions use a worker by default.
        AsyncFunction("getIsPlaying") Coroutine { ->
            withContext(Dispatchers.Main) { player.getIsPlaying() }
        }

        AsyncFunction("getCurrentClip") Coroutine { ->
            withContext(Dispatchers.Main) { player.getCurrentClipEvent() }
        }

        AsyncFunction("loadTracksForPlayback") Coroutine { tracksJson: List<Map<String, Any?>>, attempt: String, format: String ->
            val tracks = tracksJson.map { Track.fromJson(it) }
            withContext(Dispatchers.Main) { player.loadTracks(tracks, attempt, format) }
        }

        AsyncFunction("recoverNarrationQueue") Coroutine { tracksJson: List<Map<String, Any?>>, attempt: String, index: Int, position: Double ->
            val tracks = tracksJson.map { Track.fromJson(it) }
            withContext(Dispatchers.Main) { player.loadTracks(tracks, attempt, "readaloud", index to position) }
        }

        AsyncFunction("connectToActiveSession") Coroutine { tracksJson: List<Map<String, Any?>>, attempt: String, format: String ->
            val tracks = tracksJson.map { Track.fromJson(it) }
            withContext(Dispatchers.Main) { player.connectToActiveSession(tracks, attempt, format) }
        }

        AsyncFunction("getPosition") Coroutine { ->
            withContext(Dispatchers.Main) { player.getPosition() }
        }

        AsyncFunction("getCurrentTrack") Coroutine { ->
            withContext(Dispatchers.Main) { player.getCurrentTrack() }?.toJson()
        }

        AsyncFunction("getCurrentTrackIndex") Coroutine { ->
            withContext(Dispatchers.Main) { player.getCurrentTrackIndex() }
        }

        AsyncFunction("getTracks") Coroutine { ->
            withContext(Dispatchers.Main) { player.getTracks() }.map { it.toJson() }
        }

        AsyncFunction("play") Coroutine { automaticRewind: Boolean? ->
            withContext(Dispatchers.Main) { player.play(automaticRewind ?: true) }
        }

        AsyncFunction("pause") Coroutine { ->
            withContext(Dispatchers.Main) { player.pause() }
        }

        AsyncFunction("setSleepTimer") Coroutine { deadline: Double? ->
            withContext(Dispatchers.Main) { player.setSleepTimer(deadline) }
        }

        AsyncFunction("unload") Coroutine { ->
            withContext(Dispatchers.Main) { player.unload() }
        }

        AsyncFunction("skip") Coroutine { position: Double ->
            withContext(Dispatchers.Main) { player.skip(position) }
        }

        AsyncFunction("seekTo") Coroutine { relativeUri: String, position: Double, skipEmit: Boolean? ->
            withContext(Dispatchers.Main) { player.seekTo(relativeUri, position, skipEmit) }
        }

        AsyncFunction("seekBy") Coroutine { amount: Double ->
            withContext(Dispatchers.Main) { player.seekBy(amount) }
        }

        AsyncFunction("next") Coroutine { ->
            withContext(Dispatchers.Main) { player.next() }
        }

        AsyncFunction("prev") Coroutine { ->
            withContext(Dispatchers.Main) { player.prev() }
        }

        AsyncFunction("setRate") Coroutine { rate: Double ->
            withContext(Dispatchers.Main) { player.setRate(rate) }
        }

        AsyncFunction("setAutomaticRewind") Coroutine { config: Map<String, Any> ->
            withContext(Dispatchers.Main) {
                player.setAutomaticRewind(
                    enabled = config["enabled"] as Boolean,
                    afterInterruption = config["afterInterruption"] as Double,
                    afterBreak = config["afterBreak"] as Double
                )
            }
        }

        AsyncFunction("extractArchive") Coroutine
                { archiveUrl: URL, extractedUrl: URL ->
                    BookService.extractArchive(archiveUrl, extractedUrl)
                }

        // Defines a JavaScript function that always returns a Promise and whose native code
        // is by default dispatched on the different thread than the JavaScript runtime runs on.
        AsyncFunction("openPublication") Coroutine
                { bookUuid: String, publicationUri: URL, clipsJson: List<Map<String, Any>>? ->
                    val clips = clipsJson?.map { OverlayPar.fromJson(it) }
                    return@Coroutine BookService.openPublication(bookUuid, publicationUri, clips)
                        .manifest.toJSON().toMap()
                }

        AsyncFunction("getOverlayClips") Coroutine { bookUuid: String ->
            return@Coroutine BookService.getOverlayClips(bookUuid).map { it.toJson() }
        }

        AsyncFunction("buildAudiobookManifest") Coroutine
                { bookUuid: String ->
                    BookService.buildAudiobookManifest(bookUuid).toJSON().toMap()
                }

        AsyncFunction("getResource") Coroutine
                { bookUuid: String, linkMap: Map<String, Any> ->
                    val linkJson = JSONObject(linkMap)
                    val link = Link.fromJSON(linkJson) ?: return@Coroutine null
                    val resource = BookService.getResource(bookUuid, link)
                    if (link.mediaType?.isBitmap == true) {
                        val data = resource?.read()?.getOrNull() ?: return@Coroutine null
                        return@Coroutine String(Base64.getEncoder().encode(data))
                    }
                    return@Coroutine resource?.readDecodeOrNull { it.decodeString() }
                }

        AsyncFunction("searchEpub") Coroutine { bookUuid: String, query: String, scope: String, boundaryMap: Map<String, Any>?, chapterMap: Map<String, Any>?, cursor: Map<String, Int>? ->
            require(query.length <= 512)
            require(scope == "read" || scope == "chapter" || scope == "entire")
            val boundary = boundaryMap?.let { Locator.fromJSON(JSONObject(it)) }
            val chapter = chapterMap?.let { Locator.fromJSON(JSONObject(it)) }
            withContext(Dispatchers.IO) {
                EpubSearch.search(bookUuid, query, scope, boundary, chapter, cursor)
            }
        }

        AsyncFunction("getPositions") Coroutine
                { bookUuid: String ->
                    val positions = BookService.getPositions(bookUuid)
                    return@Coroutine positions.map { it.toJSON().toMap() }
                }

        AsyncFunction("getClip") Coroutine
                { bookUuid: String, locatorMap: Map<String, Any> ->
                    val locatorJson = JSONObject(locatorMap)
                    val locator = Locator.fromJSON(locatorJson) ?: return@Coroutine null
                    val clip = BookService.getClip(bookUuid, locator) ?: return@Coroutine null

                    return@Coroutine clip.toJson()
                }

        AsyncFunction("getFragment") Coroutine
                { bookUuid: String, clipUrl: String, position: Double ->
                    val clip =
                        BookService.getFragment(bookUuid, clipUrl, position)
                            ?: return@Coroutine null
                    val locator = BookService.buildFragmentLocator(bookUuid, Url.fromEpubHref(clip.textResource)!!, clip.fragmentId)
                    return@Coroutine mutableMapOf(
                        "href" to locator.href,
                        "fragment" to clip.fragmentId,
                        "locator" to locator.toJSON().toMap()
                    )
                }

        AsyncFunction("getNextFragment") Coroutine { bookUuid: String, locatorMap: Map<String, Any> ->
            val locatorJson = JSONObject(locatorMap)
            val locator = Locator.fromJSON(locatorJson) ?: return@Coroutine null
            val next = BookService.getNextFragment(bookUuid, locator) ?: return@Coroutine null
            val nextLocator = BookService.buildFragmentLocator(bookUuid, Url.fromEpubHref(next.textResource)!!, next.fragmentId)

            mutableMapOf(
                "href" to nextLocator.href,
                "fragment" to next.fragmentId,
                "locator" to nextLocator.toJSON().toMap()
            )
        }

        AsyncFunction("getPreviousFragment") Coroutine { bookUuid: String, locatorMap: Map<String, Any> ->
            val locatorJson = JSONObject(locatorMap)
            val locator = Locator.fromJSON(locatorJson) ?: return@Coroutine null
            val previous =
                BookService.getPreviousFragment(bookUuid, locator) ?: return@Coroutine null
            val previousLocator = BookService.buildFragmentLocator(bookUuid, Url.fromEpubHref(previous.textResource)!!, previous.fragmentId)

            mutableMapOf(
                "href" to previousLocator.href,
                "fragment" to previous.fragmentId,
                "locator" to previousLocator.toJSON().toMap()
            )
        }

        AsyncFunction("locateLink") { bookUuid: String, linkMap: Map<String, Any> ->
            val linkJson = JSONObject(linkMap)
            val link = Link.fromJSON(linkJson) ?: throw Exception("Failed to parse link from json")
            val locator = BookService.locateLink(bookUuid, link)
            return@AsyncFunction locator?.toJSON()?.toMap()
        }

        View(EpubView::class) {
            Events(
                "onLocatorChange",
                "onReaderMovement",
                "onNarrationFollowChange",
                "onMiddleTouch",
                "onSelection",
                "onDoubleTouch",
                "onError",
                "onHighlightTap",
                "onBookmarkPageChanged",
                "onShowFootnote"
            )

            Prop("bookUuid") { view: EpubView, prop: String ->
                view.pendingProps.bookUuid = prop
            }

            AsyncFunction("goForward") { view: EpubView ->
                view.turnPage(forward = true)
            }

            AsyncFunction("goBackward") { view: EpubView ->
                view.turnPage(forward = false)
            }

            AsyncFunction("navigateAndroidPassage") Coroutine { view: EpubView, locatorMap: Map<String, Any>, mode: String, markMention: Boolean ->
                val locator = Locator.fromJSON(JSONObject(locatorMap)) ?: return@Coroutine false
                withContext(Dispatchers.Main) { view.navigateAndroidPassage(locator, mode, markMention) }
            }

            AsyncFunction("getNarrationViewportStart") Coroutine { view: EpubView, chapterMap: Map<String, Any>? ->
                val chapter = chapterMap?.let { Locator.fromJSON(JSONObject(it)) }
                withContext(Dispatchers.Main) {
                    view.findNarrationSentence(selection = false, chapter = chapter)?.toJSON()?.toMap()
                }
            }

            AsyncFunction("getNarrationSelectionStart") Coroutine { view: EpubView, locatorMap: Map<String, Any>? ->
                val highlight = locatorMap?.let { Locator.fromJSON(JSONObject(it)) }
                withContext(Dispatchers.Main) {
                    view.findNarrationSentence(selection = true, highlight = highlight)?.toJSON()?.toMap()
                }
            }

            AsyncFunction("getBookmarkPage") Coroutine { view: EpubView ->
                withContext(Dispatchers.Main) { view.getBookmarkPage() }
            }

            AsyncFunction("getFragmentPageProportion") Coroutine { view: EpubView, fragmentId: String ->
                return@Coroutine view.getFragmentPageProportion(fragmentId)
            }

            AsyncFunction("clearSelection") Coroutine { view: EpubView ->
                // Clearing runs JavaScript in the navigator's WebView.
                withContext(Dispatchers.Main) {
                    view.navigator?.clearSelection()
                }
            }

            AsyncFunction("getCurrentSelection") Coroutine { view: EpubView ->
                withContext(Dispatchers.Main) {
                    view.navigator?.currentSelection()?.locator?.toJSON()?.toMap()
                }
            }

            Prop("locator") { view: EpubView, prop: Map<String, Any>? ->
                if (prop == null) {
                    view.pendingProps.locator = null
                    return@Prop
                }

                val locator = Locator.fromJSON(JSONObject(prop)) ?: return@Prop

                view.pendingProps.locator = locator
            }

            Prop("isPlaying") { view: EpubView, prop: Boolean? ->
                val isPlaying = prop ?: false
                view.pendingProps.isPlaying = isPlaying
            }

            Prop("narrationEnabled") { view: EpubView, prop: Boolean ->
                view.pendingProps.narrationEnabled = prop
            }

            Prop("narrationSuspended") { view: EpubView, prop: Boolean ->
                view.pendingProps.narrationSuspended = prop
            }

            Prop("narrationNavigationHeld") { view: EpubView, prop: Boolean ->
                view.pendingProps.narrationNavigationHeld = prop
            }

            Prop("narrationDetached") { view: EpubView, prop: Boolean ->
                view.pendingProps.narrationDetached = prop
            }

            Prop("highlights") { view: EpubView, prop: List<Map<String, Any>> ->
                val highlights =
                    prop.mapNotNull {
                        val id = it["uuid"] as String
                        val color =
                            when (it["color"] as String) {
                                "yellow" -> 0xffffff00.toInt()
                                "red" -> 0xffff0000.toInt()
                                "green" -> 0xff00ff00.toInt()
                                "blue" -> 0xff0000ff.toInt()
                                "magenta" -> 0xffff00ff.toInt()
                                else -> 0xffffff00.toInt()
                            }
                        val locatorJson = JSONObject(it["locator"] as Map<*, *>)
                        val locator = Locator.fromJSON(locatorJson) ?: return@mapNotNull null
                        return@mapNotNull Highlight(id, color, locator)
                    }

                view.pendingProps.highlights = highlights
            }

            Prop("pageBookmarks") { view: EpubView, prop: List<Map<String, Any>> ->
                view.pendingProps.bookmarks = prop.mapNotNull { bookmark ->
                    val id = bookmark["uuid"] as? String ?: return@mapNotNull null
                    val json = bookmark["locator"] as? Map<*, *> ?: return@mapNotNull null
                    val locator = Locator.fromJSON(JSONObject(json)) ?: return@mapNotNull null
                    EpubBookmark(id, locator)
                }
            }

            Prop("colorTheme") { view: EpubView, prop: Map<String, String> ->
                val foregroundHex = prop["foreground"] ?: "#000000"
                val backgroundHex = prop["background"] ?: "#FFFFFF"
                view.pendingProps.foreground = foregroundHex.toColorInt()
                view.pendingProps.background = backgroundHex.toColorInt()
            }

            Prop("readaloudColor") { view: EpubView, prop: String ->
                view.pendingProps.readaloudColor = prop.toColorInt()
            }

            Prop("readaloudDecoratorStyle") { view: EpubView, prop: String? ->
                view.pendingProps.readaloudDecoratorStyle = prop
            }

            Prop("scrollMode") { view: EpubView, prop: Boolean? ->
                view.pendingProps.scrollMode = prop ?: false
            }

            Prop("fontScale") { view: EpubView, prop: Double ->
                view.pendingProps.fontSize = prop
            }

            Prop("marginLeft") { view: EpubView, prop: Int ->
                view.pendingProps.marginLeft = prop
            }

            Prop("marginRight") { view: EpubView, prop: Int ->
                view.pendingProps.marginRight = prop
            }

            Prop("lineHeight") { view: EpubView, prop: Double ->
                view.pendingProps.lineHeight = prop
            }

            Prop("textAlign") { view: EpubView, prop: String ->
                val textAlign =
                    when (prop) {
                        "left" -> TextAlign.LEFT
                        else -> TextAlign.JUSTIFY
                    }

                view.pendingProps.textAlign = textAlign
            }

            Prop("customFonts") { view: EpubView, prop: List<Map<String, String>> ->
                view.pendingProps.customFonts = prop.mapNotNull { font ->
                    val uri = font["uri"]?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
                    val name = font["name"]?.takeIf { it.isNotBlank() } ?: return@mapNotNull null

                    CustomFont(uri, name, font["type"] ?: "ttf")
                }
            }

            Prop("fontFamily") { view: EpubView, prop: String ->
                view.pendingProps.fontFamily = FontFamily(prop)
            }

            OnViewDidUpdateProps { view: EpubView ->
                view.player = player
                view.finalizeProps()
            }

            OnViewDestroys { view: EpubView ->
                view.destroyNavigator()
            }
        }
    }

    override fun onClipChanged(overlayPar: OverlayPar, locator: Locator, source: PlaybackClipSource) {
        sendEvent("clipChanged", overlayPar.toClipEvent(locator, source))
    }

    override fun onNarrationChanged() {
        EpubView.current?.let { view -> view.post { view.narrationChanged() } }
    }

    override fun onIsPlayingChanged(isPlaying: Boolean) {
        this.sendEvent("isPlayingChanged", mapOf("isPlaying" to isPlaying))
    }

    override fun onPositionChanged(position: Double) {
        this.sendEvent("positionChanged", mapOf("position" to position))
    }

    override fun onSleepTimerExpired(deadline: Double) {
        this.sendEvent("sleepTimerExpired", mapOf("deadline" to deadline))
    }

    override fun onTrackChanged(track: Track, position: Double, index: Int) {
        this.sendEvent("trackChanged", mapOf("track" to track.toJson(), "position" to position, "index" to index))
    }

}

internal fun OverlayPar.toClipEvent(locator: Locator, source: PlaybackClipSource): Map<String, Any> =
    toJson() + mapOf("locator" to locator.toJSON().toMap(), "source" to source.toJson())
