@file:OptIn(InternalReadiumApi::class)

package expo.modules.readium

import android.annotation.SuppressLint
import android.os.Bundle
import android.view.ActionMode
import android.view.Menu
import android.view.View
import androidx.fragment.app.Fragment
import androidx.fragment.app.FragmentActivity
import androidx.fragment.app.commitNow
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch
import org.readium.r2.navigator.epub.EpubDefaults
import org.readium.r2.navigator.epub.EpubNavigatorFactory
import org.readium.r2.navigator.epub.EpubNavigatorFragment
import org.readium.r2.navigator.epub.EpubPreferences
import org.readium.r2.navigator.epub.css.FontStyle
import org.readium.r2.navigator.epub.css.FontWeight
import org.readium.r2.navigator.epub.css.RsProperties
import org.readium.r2.navigator.preferences.FontFamily
import org.readium.r2.navigator.util.BaseActionModeCallback
import org.readium.r2.shared.ExperimentalReadiumApi
import org.readium.r2.shared.InternalReadiumApi
import org.readium.r2.shared.extensions.toMap
import org.readium.r2.shared.publication.Publication
import kotlin.math.ceil

class SelectionActionModeCallback(private val epubView: EpubView) : BaseActionModeCallback() {
    override fun onCreateActionMode(mode: ActionMode?, menu: Menu?): Boolean {
        epubView.holdSelection()
        val activity: FragmentActivity? = epubView.appContext.currentActivity as FragmentActivity?
        activity?.lifecycleScope?.launch {
            val selection = epubView.navigator?.currentSelection() ?: return@launch
            selection.rect?.let {
                val x = ceil(it.centerX() / epubView.resources.displayMetrics.density).toInt()
                val y = ceil(it.top / epubView.resources.displayMetrics.density).toInt() - 16
                epubView.onSelection(
                    mapOf(
                        "locator" to selection.locator.toJSON().toMap(),
                        "x" to x,
                        "y" to y
                    )
                )
            }
        }

        return true
    }

    override fun onDestroyActionMode(mode: ActionMode) {
        epubView.handleSelectionCleared()
    }
}

@SuppressLint("ViewConstructor")
@OptIn(ExperimentalReadiumApi::class)
class EpubFragment(
    private val publication: Publication,
    private val listener: EpubView
) : Fragment(R.layout.fragment_reader) {
    var navigator: EpubNavigatorFragment? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        childFragmentManager.fragmentFactory = EpubNavigatorFactory(
            publication,
            EpubNavigatorFactory.Configuration(
                defaults = EpubDefaults(
                    publisherStyles = false
                ),
            ),
        ).createFragmentFactory(
            listener.props!!.locator,
            listener = listener,
            paginationListener = listener,
            configuration = EpubNavigatorFragment.Configuration {
                val families = listOf(
                    "Source Serif 4", "Lora", "Atkinson Hyperlegible", "EB Garamond",
                    "Crimson Pro", "Libre Baskerville", "Merriweather", "Alegreya", "Charis SIL",
                    "Source Sans 3", "Noto Sans", "Lexend", "IBM Plex Sans"
                )
                // Lexend has no italic faces. Let the browser synthesize emphasis.
                fun styles(family: String) = if (family == "Lexend") listOf("Regular", "Bold")
                    else listOf("Regular", "Italic", "Bold", "BoldItalic")
                fun path(family: String, style: String) =
                    "fonts/${family.replace(" ", "")}-$style.ttf"

                servedAssets = listOf("fonts/Literata_500Medium.ttf") +
                    families.flatMap { family -> styles(family).map { path(family, it) } }
                shouldApplyInsetsPadding = false
                disablePageTurnsWhileScrolling = true

                addFontFamilyDeclaration(FontFamily("Literata")) {
                    addFontFace {
                        addSource("fonts/Literata_500Medium.ttf")
                        setFontStyle(FontStyle.NORMAL)
                        setFontWeight(FontWeight.NORMAL)
                    }
                }

                for (family in families) {
                    addFontFamilyDeclaration(FontFamily(family)) {
                        for (style in styles(family)) {
                            addFontFace {
                                addSource(path(family, style))
                                setFontStyle(if (style.endsWith("Italic")) FontStyle.ITALIC else FontStyle.NORMAL)
                                setFontWeight(if (style.startsWith("Bold")) FontWeight.BOLD else FontWeight.NORMAL)
                            }
                        }
                    }
                }

                // Custom fonts are imported at runtime, so they live outside the app's assets,
                // which is the only place Readium can serve an `addSource` path from on Android.
                // EpubView injects them into the pages as data URLs instead.

                selectionActionModeCallback = SelectionActionModeCallback(listener)

                registerJavascriptInterface("storytellerAPI") {
                    listener.setupUserScript(it)
                }
            },
            initialPreferences = listener.layoutPreferences(),
        )

        super.onCreate(savedInstanceState)
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)

        val navigatorFragmentTag = getString(R.string.epub_navigator_tag)

        if (savedInstanceState == null) {
            childFragmentManager.commitNow {
                setReorderingAllowed(true)
                add(
                    R.id.fragment_reader_container,
                    EpubNavigatorFragment::class.java,
                    Bundle(),
                    navigatorFragmentTag
                )
            }
        }
        navigator =
            childFragmentManager.findFragmentByTag(navigatorFragmentTag) as EpubNavigatorFragment
    }
}
