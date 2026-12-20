import ExpoModulesCore
import Foundation
import WebKit
import ReadiumShared
import ReadiumNavigator
import ReadiumAdapterGCDWebServer

typealias Color = ReadiumNavigator.Color
typealias TextAlignment = ReadiumNavigator.TextAlignment

struct Highlight: Equatable {
    var id: String
    var color: UIColor
    var locator: Locator
}

struct CustomFont: Equatable {
    var uri: String
    var name: String
    var type: String
}

struct ReadingStyle: Decodable {
    enum Hyphens: String, Decodable { case auto, on, off }

    var paragraphSpacing = 0.5
    var paragraphIndent: Double?
    var wordSpacing = 0.0
    var letterSpacing = 0.0
    var hyphens = Hyphens.auto
    var columns = ColumnCount.auto
    var intensity = 1.0
    var focus = 0.0
    var keepPaused = false
    var sheetTop: CGFloat?
}

struct Props {
    var bookId: String?
    var locator: Locator?
    var isPlaying: Bool?
    var highlights: [Highlight]?
    var bookmarks: [Locator]?
    var readaloudColor: Color?
    var readaloudDecoratorStyle: String?
    var customFonts: [CustomFont]?
    var foreground: Color?
    var background: Color?
    var fontFamily: FontFamily?
    var lineHeight: Double?
    var readingStyle: ReadingStyle?
    var cueScript: String?
    var narrationEnabled: Bool?
    var narrationNavigationHeld: Bool?
    var fontSize: Double?
    var textAlign: TextAlignment?
    var marginLeft: Int?
    var marginRight: Int?
    var scrollMode: Bool?
}

struct FinalizedProps {
    var bookId: String
    var locator: Locator?
    var isPlaying: Bool
    var highlights: [Highlight]
    var bookmarks: [Locator]
    var readaloudColor: Color
    var readaloudDecoratorStyle: String
    var customFonts: [CustomFont]
    var foreground: Color
    var background: Color
    var fontFamily: FontFamily
    var lineHeight: Double
    var readingStyle: ReadingStyle
    var cueScript: String
    var narrationEnabled: Bool
    var narrationNavigationHeld: Bool
    var fontSize: Double
    var textAlign: TextAlignment
    var marginLeft: Int
    var marginRight: Int
    var scrollMode: Bool

    var preferences: EPUBPreferences {
        EPUBPreferences(
            backgroundColor: background,
            columnCount: scrollMode ? .auto : readingStyle.columns,
            fontFamily: fontFamily,
            fontSize: fontSize,
            hyphens: readingStyle.hyphens == .auto ? nil : readingStyle.hyphens == .on,
            // Readium Swift 3.6 divides this preference by two in ReadiumCSS.
            letterSpacing: readingStyle.letterSpacing * 2,
            lineHeight: lineHeight,
            paragraphIndent: readingStyle.paragraphIndent,
            paragraphSpacing: readingStyle.paragraphSpacing,
            scroll: scrollMode,
            textAlign: textAlign,
            textColor: foreground,
            wordSpacing: readingStyle.wordSpacing
        )
    }
}

private struct EPUBLayoutChange {
    let finalProps: FinalizedProps
    let layoutModeChanged: Bool
    let enteredPageLayout: Bool
    let locatorChangedFromExternalUpdate: Bool
}

private protocol EPUBLayoutBehavior {
    func shouldNavigateToLocator(on view: EPUBView, change: EPUBLayoutChange) -> Bool
    func navigate(to locator: Locator, on view: EPUBView)
    func handleExternalLocatorChange(
        on view: EPUBView,
        change: EPUBLayoutChange,
        didNavigateToLocator: Bool
    )
    func keepPlayingLocatorVisible(
        on view: EPUBView,
        change: EPUBLayoutChange,
        didNavigateToLocator: Bool
    )
    func isProgressionVisible(
        on view: EPUBView,
        currentLocator: Locator,
        progression: Double
    ) async -> Bool?
    func findOnPage(on view: EPUBView, locator: Locator)
    func goBackwardFromScript(on view: EPUBView) async
    func goForwardFromScript(on view: EPUBView) async
}

private struct PagedEPUBLayoutBehavior: EPUBLayoutBehavior {
    func shouldNavigateToLocator(on view: EPUBView, change: EPUBLayoutChange) -> Bool {
        guard let locator = change.finalProps.locator else {
            return false
        }

        return !change.enteredPageLayout && locator != view.navigator?.currentLocation
    }

    func navigate(to locator: Locator, on view: EPUBView) {
        view.go(locator: locator)
    }

    func handleExternalLocatorChange(
        on view: EPUBView,
        change: EPUBLayoutChange,
        didNavigateToLocator: Bool
    ) {}

    func keepPlayingLocatorVisible(
        on view: EPUBView,
        change: EPUBLayoutChange,
        didNavigateToLocator: Bool
    ) {}

    func isProgressionVisible(
        on view: EPUBView,
        currentLocator: Locator,
        progression: Double
    ) async -> Bool? {
        await view.isPagedProgressionVisible(currentLocator: currentLocator, progression: progression)
    }

    func findOnPage(on view: EPUBView, locator: Locator) {
        view.findOnPageInPagedLayout(locator: locator)
    }

    func goBackwardFromScript(on view: EPUBView) async {
        await view.navigator?.goBackward(options: .animated)
    }

    func goForwardFromScript(on view: EPUBView) async {
        await view.navigator?.goForward(options: .animated)
    }
}

private struct ScrollEPUBLayoutBehavior: EPUBLayoutBehavior {
    func shouldNavigateToLocator(on view: EPUBView, change: EPUBLayoutChange) -> Bool {
        guard let locator = change.finalProps.locator else {
            return false
        }

        let currentLocation = view.navigator?.currentLocation
        return change.layoutModeChanged ||
            currentLocation == nil ||
            locator.href != currentLocation?.href
    }

    func navigate(to locator: Locator, on view: EPUBView) {
        view.go(locator: locator, scrollAfterNavigation: true)
    }

    func handleExternalLocatorChange(
        on view: EPUBView,
        change: EPUBLayoutChange,
        didNavigateToLocator: Bool
    ) {
        guard !didNavigateToLocator,
              change.locatorChangedFromExternalUpdate,
              !change.finalProps.isPlaying,
              let locator = change.finalProps.locator else {
            return
        }

        // In active playback, same-resource updates are centered below; go() top-aligns first.
        view.go(locator: locator, scrollAfterNavigation: true)
    }

    func keepPlayingLocatorVisible(
        on view: EPUBView,
        change: EPUBLayoutChange,
        didNavigateToLocator: Bool
    ) {
        guard !didNavigateToLocator,
              change.finalProps.isPlaying,
              let locator = change.finalProps.locator else {
            return
        }

        Task {
            guard view.props?.isPlaying == true, view.props?.narrationNavigationHeld == false,
                  view.props?.locator == locator else { return }
            await view.scrollFragmentIntoView(locator: locator)
        }
    }

    func isProgressionVisible(
        on view: EPUBView,
        currentLocator: Locator,
        progression: Double
    ) async -> Bool? {
        await view.isScrollProgressionVisible(progression: progression)
    }

    func findOnPage(on view: EPUBView, locator: Locator) {
        view.findOnPageInScrollLayout(locator: locator)
    }

    func goBackwardFromScript(on view: EPUBView) async {
        if await view.isAtScrollBoundary(end: false) {
            await view.navigator?.goBackward(options: .animated)
        } else {
            await view.scrollCurrentResource(goForward: false)
        }
    }

    func goForwardFromScript(on view: EPUBView) async {
        if await view.isAtScrollBoundary(end: true) {
            await view.navigator?.goForward(options: .animated)
        } else {
            await view.scrollCurrentResource(goForward: true)
        }
    }
}

private let sentenceTapScript = """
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
    """

class EPUBView: ExpoView {
    static weak var current: EPUBView?

    private let templates = HTMLDecorationTemplate.defaultTemplates()
    let onLocatorChange = EventDispatcher()
    let onMiddleTouch = EventDispatcher()
    let onDoubleTouch = EventDispatcher()
    let onSelection = EventDispatcher()
    let onError = EventDispatcher()
    let onHighlightTap = EventDispatcher()
    let onBookmarksActivate = EventDispatcher()
    let onShowFootnote = EventDispatcher()

    public var navigator: EPUBNavigatorViewController?

    public var pendingProps: Props = Props()
    public var props: FinalizedProps?


    private var changingResource = false
    private let documents = NSHashTable<WKWebView>.weakObjects()
    private var cueRevision = 0
    private var lastEmittedLocator: Locator?
    private let pagedLayoutBehavior = PagedEPUBLayoutBehavior()
    private let scrollLayoutBehavior = ScrollEPUBLayoutBehavior()
    private var initialLocatorEmissionInProgress = false
    private var displayedLocator: Locator?
    private var displayedLocatorRevision = 0
    private var referenceNavigationID: UUID?
    private var referenceNavigationTask: Task<Void, Never>?
    private var referenceNavigationTimeout: Task<Void, Never>?
    private var referenceNavigationCompletion: ((Bool) -> Void)?

    private func javascriptStringLiteral(_ value: String) -> String {
        guard let data = try? JSONEncoder().encode(value),
              let string = String(data: data, encoding: .utf8) else {
            return "\"\""
        }

        return string
    }

    private func javascriptStringArrayLiteral(_ values: [String]) -> String {
        guard let data = try? JSONEncoder().encode(values),
              let string = String(data: data, encoding: .utf8) else {
            return "[]"
        }

        return string
    }

    private func isSameLocatorPosition(_ lhs: Locator?, _ rhs: Locator?) -> Bool {
        guard let lhs, let rhs else {
            return lhs == nil && rhs == nil
        }

        guard lhs.href.isEquivalentTo(rhs.href) else {
            return false
        }

        let lhsFragment = lhs.locations.fragments.first
        let rhsFragment = rhs.locations.fragments.first
        if lhsFragment != nil || rhsFragment != nil {
            return lhsFragment == rhsFragment
        }

        switch (lhs.locations.progression, rhs.locations.progression) {
        case let (lhsProgression?, rhsProgression?):
            return abs(lhsProgression - rhsProgression) < 0.00001
        case (nil, nil):
            return true
        default:
            return false
        }
    }

    private func emitLocatorChange(_ locator: Locator) {
        lastEmittedLocator = locator
        onLocatorChange(locator.json)
    }

    private func shouldGateInitialLocatorEmission(for locator: Locator?) -> Bool {
        guard let locator else {
            return false
        }

        return locator.locations.fragments.first != nil || locator.locations.progression != nil
    }

    private func emitInitialCurrentLocatorIfReady() async {
        guard initialLocatorEmissionInProgress else {
            return
        }

        await emitCurrentLocator(suppressIfPropLocatorVisible: true)
        initialLocatorEmissionInProgress = false
    }

    private func layoutBehavior(for props: FinalizedProps? = nil) -> any EPUBLayoutBehavior {
        if (props ?? self.props)?.scrollMode == true {
            return scrollLayoutBehavior
        }

        return pagedLayoutBehavior
    }

    public func finalizeProps() {
        let oldProps = props

        let finalProps = FinalizedProps(
            bookId: pendingProps.bookId!,
            locator: pendingProps.locator,
            isPlaying: pendingProps.isPlaying ?? oldProps?.isPlaying ?? false,
            highlights: pendingProps.highlights ?? oldProps?.highlights ?? [],
            bookmarks: pendingProps.bookmarks ?? oldProps?.bookmarks ?? [],
            readaloudColor: pendingProps.readaloudColor ?? oldProps?.readaloudColor ?? Color(color: .yellow)!,
            readaloudDecoratorStyle: pendingProps.readaloudDecoratorStyle ?? oldProps?.readaloudDecoratorStyle ?? "highlight",
            customFonts: pendingProps.customFonts ?? oldProps?.customFonts ?? [],
            foreground: pendingProps.foreground ?? oldProps?.foreground ?? Color(hex: "#111111")!,
            background: pendingProps.background ?? oldProps?.background ?? Color(hex: "#FFFFFF")!,
            fontFamily: pendingProps.fontFamily ?? oldProps?.fontFamily ?? FontFamily(rawValue: "Literata"),
            lineHeight: pendingProps.lineHeight ?? oldProps?.lineHeight ?? 1.4,
            readingStyle: pendingProps.readingStyle ?? oldProps?.readingStyle ?? ReadingStyle(),
            cueScript: pendingProps.cueScript ?? oldProps?.cueScript ?? "",
            narrationEnabled: pendingProps.narrationEnabled ?? false,
            narrationNavigationHeld: pendingProps.narrationNavigationHeld ?? false,
            fontSize: pendingProps.fontSize ?? oldProps?.fontSize ?? 1.0,
            textAlign: pendingProps.textAlign ?? oldProps?.textAlign ?? TextAlignment.justify,
            marginLeft: pendingProps.marginLeft ?? oldProps?.marginLeft ?? 0,
            marginRight: pendingProps.marginRight ?? oldProps?.marginRight ?? 0,
            scrollMode: pendingProps.scrollMode ?? oldProps?.scrollMode ?? false
        )

        props = finalProps
        let scrollModeChanged = oldProps.map { finalProps.scrollMode != $0.scrollMode } ?? false
        if scrollModeChanged { cancelReferenceNavigation() }
        let enteredPageLayout = oldProps?.scrollMode == true && !finalProps.scrollMode
        let locatorChangedFromExternalUpdate = finalProps.locator != nil &&
            !isSameLocatorPosition(finalProps.locator, oldProps?.locator) &&
            !isSameLocatorPosition(finalProps.locator, lastEmittedLocator)
        let playbackStarted = finalProps.isPlaying && oldProps?.isPlaying != true
        let layoutChange = EPUBLayoutChange(
            finalProps: finalProps,
            layoutModeChanged: scrollModeChanged,
            enteredPageLayout: enteredPageLayout,
            locatorChangedFromExternalUpdate: locatorChangedFromExternalUpdate
        )
        let layoutBehavior = layoutBehavior(for: finalProps)

        let recreate = finalProps.bookId != oldProps?.bookId || finalProps.customFonts != oldProps?.customFonts
        if recreate {
            destroyNavigator()
            initializeNavigator()
        } else if oldProps?.preferences != finalProps.preferences {
            navigator?.submitPreferences(finalProps.preferences)
        }

        if !recreate && (finalProps.marginLeft != oldProps?.marginLeft || finalProps.marginRight != oldProps?.marginRight) {
            for document in documents.allObjects {
                applyMargins(to: document)
            }
        }
        if !recreate && finalProps.cueScript != oldProps?.cueScript {
            let expression = finalProps.cueScript.isEmpty ? "null" : finalProps.cueScript
            for document in documents.allObjects {
                document.evaluateJavaScript("storyteller.clearCue?.(); storyteller.cue = (\(expression));", completionHandler: nil)
            }
        }
        let beganBrowsing = finalProps.narrationNavigationHeld && oldProps?.narrationNavigationHeld != true
        if oldProps?.narrationEnabled == true && (!finalProps.narrationEnabled || beganBrowsing) {
            clearNarration()
        }

        // A theme change, a pause or a viewport echo is not a navigation request.
        if !recreate && !finalProps.narrationNavigationHeld && (locatorChangedFromExternalUpdate || playbackStarted) {
            let navigate = layoutBehavior.shouldNavigateToLocator(on: self, change: layoutChange)
            if navigate, let locator = finalProps.locator {
                layoutBehavior.navigate(to: locator, on: self)
            } else {
                layoutBehavior.handleExternalLocatorChange(on: self, change: layoutChange, didNavigateToLocator: false)
            }
            layoutBehavior.keepPlayingLocatorVisible(on: self, change: layoutChange, didNavigateToLocator: navigate)
        }

        refreshNarration()
        if !recreate && finalProps.highlights != oldProps?.highlights {
            decorateHighlights()
        }

        if finalProps.bookmarks != oldProps?.bookmarks, let locator = finalProps.locator {
            findOnPage(locator: locator)
        }
    }

    // the fuck is this?
    private var didTapWork: DispatchWorkItem?

    public func initializeNavigator() {
        guard let publication = BookService.shared.getPublication(for: props!.bookId) else {
            print("skipping navigator init, publication has not yet been opened")
            return
        }

        let gatesInitialLocatorEmission = shouldGateInitialLocatorEmission(for: props!.locator)
        initialLocatorEmissionInProgress = gatesInitialLocatorEmission

        let resources = Bundle.main.resourceURL!

        let readingFonts = [
            "Source Serif 4", "Lora", "Atkinson Hyperlegible", "EB Garamond",
            "Crimson Pro", "Libre Baskerville", "Merriweather", "Alegreya", "Charis SIL",
            "Source Sans 3", "Noto Sans", "Lexend", "IBM Plex Sans",
        ].map { family in
            let prefix = family.replacingOccurrences(of: " ", with: "")
            let styles = family == "Lexend" ? ["Regular", "Bold"] : ["Regular", "Italic", "Bold", "BoldItalic"]
            let faces = styles.map { style in
                CSSFontFace(
                    file: FileURL(url: resources.appendingPathComponent("\(prefix)-\(style).ttf"))!,
                    style: style.hasSuffix("Italic") ? .italic : .normal,
                    weight: .standard(style.hasPrefix("Bold") ? .bold : .normal)
                )
            }
            return CSSFontFamilyDeclaration(
                fontFamily: FontFamily(rawValue: family),
                fontFaces: faces
            ).eraseToAnyHTMLFontFamilyDeclaration()
        }

        let fontFamilyDeclarations = [
            CSSFontFamilyDeclaration(
                fontFamily: FontFamily(rawValue: "OpenDyslexic"),
                fontFaces: [
                    CSSFontFace(
                        file: FileURL(url:resources.appendingPathComponent("OpenDyslexic-Regular.otf"))!,
                        style: .normal, weight: .standard(.normal)
                    ),
                    CSSFontFace(
                        file: FileURL(url:resources.appendingPathComponent("OpenDyslexic-Bold.otf"))!,
                        style: .normal, weight: .standard(.bold)
                    ),
                    CSSFontFace(
                        file: FileURL(url:resources.appendingPathComponent("OpenDyslexic-Italic.otf"))!,
                        style: .italic, weight: .standard(.normal)
                    ),
                    CSSFontFace(
                        file: FileURL(url:resources.appendingPathComponent("OpenDyslexic-Bold-Italic.otf"))!,
                        style: .italic, weight: .standard(.bold)
                    ),
                ]
            ).eraseToAnyHTMLFontFamilyDeclaration(),
            CSSFontFamilyDeclaration(
                fontFamily: FontFamily(rawValue: "Literata"),
                fontFaces: [
                    CSSFontFace(
                        file: FileURL(url:resources.appendingPathComponent("Literata_500Medium.ttf"))!,
                        style: .normal, weight: .standard(.normal)
                    ),
                ]
            ).eraseToAnyHTMLFontFamilyDeclaration(),
        ] + readingFonts + props!.customFonts.map {
            CSSFontFamilyDeclaration(
                fontFamily: FontFamily(rawValue: $0.name),
                fontFaces: [
                    CSSFontFace(
                        file: FileURL(string: $0.uri)!,
                        style: .normal,
                        weight: .variable(200...900)
                    )
            ]).eraseToAnyHTMLFontFamilyDeclaration()
        }

        guard let navigator = try? EPUBNavigatorViewController(
            publication: publication,
            initialLocation: props!.locator,
            config: .init(
                preferences: props!.preferences,
                defaults: EPUBDefaults(
                    publisherStyles: false
                ),
                disablePageTurnsWhileScrolling: true,
                decorationTemplates: templates,
                fontFamilyDeclarations: fontFamilyDeclarations
            ),
            httpServer: GCDHTTPServer(assetRetriever: BookService.shared.retriever)
        ) else {
            initialLocatorEmissionInProgress = false
            print("Failed to create Navigator instance")
            return
        }

        navigator.delegate = self
        clipsToBounds = true
        addSubview(navigator.view)
        self.navigator = navigator

        self.decorateHighlights()
        self.navigator?.observeDecorationInteractions(inGroup: "highlights") { [weak self] event in
            guard let rect = event.rect else {
                return
            }
            self?.onHighlightTap(["decoration": event.decoration.id, "x": rect.midX, "y": rect.minY])
        }
        EPUBView.current = self

        if !gatesInitialLocatorEmission {
            Task {
                await emitCurrentLocator()
            }
        }
    }

    public func destroyNavigator() {
        cancelReferenceNavigation()
        displayedLocator = nil
        initialLocatorEmissionInProgress = false
        self.navigator?.view.removeFromSuperview()
        self.navigator = nil
        documents.removeAllObjects()
        cueRevision += 1
        lastEmittedLocator = nil

        if EPUBView.current === self {
            EPUBView.current = nil
        }
    }

    private func applyMargins(to document: WKWebView) {
        guard let props else { return }
        document.evaluateJavaScript(
            "globalThis.storyteller?.setMargins?.(\(props.marginLeft), \(props.marginRight))",
            completionHandler: nil
        )
    }

    private func propLocatorVisibility(
        _ propLocator: Locator?,
        currentLocator: Locator,
        navigator epubNav: EPUBNavigatorViewController
    ) async -> Bool? {
        guard propLocator?.href.isEquivalentTo(currentLocator.href) == true else { return false }
        if let fragment = propLocator?.locations.fragments.first {
            let result = await epubNav.evaluateJavaScript("""
                (function() {
                    if (!globalThis.storyteller?.isVisible) return null;
                    const element = document.getElementById(\(javascriptStringLiteral(fragment)));
                    if (!element || !element.getClientRects()[0]) return null;
                    return storyteller.isVisible(element);
                })();
            """)

            switch result {
            case .failure(let e):
                print(e)
                return nil
            case .success(let anyValue):
                return anyValue as? Bool
            }
        }

        if let progression = propLocator?.locations.progression {
            return await layoutBehavior().isProgressionVisible(
                on: self,
                currentLocator: currentLocator,
                progression: progression
            )
        }

        return nil
    }

    func emitCurrentLocator(suppressIfPropLocatorVisible: Bool = false) async {
        guard let epubNav = navigator else {
            return
        }
        guard let currentLocator = epubNav.currentLocation else {
            return
        }

        let propLocator = props?.locator
        let isPropLocatorOnPage = await propLocatorVisibility(
            propLocator,
            currentLocator: currentLocator,
            navigator: epubNav
        )

        let found = await epubNav.firstVisibleElementLocator()
        guard navigator === epubNav, currentLocator == epubNav.currentLocation else { return }
        let merged = found.map { f in
            currentLocator.copy(locations: {
                $0.fragments = f.locations.fragments
                $0.otherLocations["cssSelector"] = f.locations.cssSelector
            })
        }

        guard let isPropLocatorOnPage else {
            if suppressIfPropLocatorVisible && propLocator != nil {
                return
            }

            emitLocatorChange(merged ?? currentLocator)
            return
        }

        // If the locator specified by the prop is still on the page, don't emit
        // a change event. We haven't actually changed the page.
        if merged == nil && !isPropLocatorOnPage {
            emitLocatorChange(merged ?? currentLocator)
            return
        }

        if isPropLocatorOnPage && suppressIfPropLocatorVisible {
            return
        }

        // If the locator specified by the prop is still on the page,
        // we still need to emit if we're adding fragments that we didn't
        // have initially
        if isPropLocatorOnPage && (props?.locator?.locations.fragments.count ?? 0) > 0 {
            return
        }
        emitLocatorChange(merged ?? currentLocator)
    }

    private func referenceResourceHref(_ href: AnyURL) -> AnyURL? {
        guard var components = URLComponents(string: href.string) else { return nil }
        components.fragment = nil
        guard let url = components.url else { return nil }
        return AnyURL(url: url)
    }

    private func finishReferenceNavigation(id: UUID, success: Bool) {
        guard referenceNavigationID == id else { return }
        let completion = referenceNavigationCompletion
        referenceNavigationID = nil
        referenceNavigationCompletion = nil
        referenceNavigationTask?.cancel()
        referenceNavigationTask = nil
        referenceNavigationTimeout?.cancel()
        referenceNavigationTimeout = nil
        completion?(success)
    }

    private func cancelReferenceNavigation() {
        if let id = referenceNavigationID {
            finishReferenceNavigation(id: id, success: false)
        }
    }

    @MainActor
    func navigateToReference(locator: Locator, visibilityOnly: Bool = false) async -> Bool {
        if !visibilityOnly { cancelReferenceNavigation() }
        guard let nav = navigator,
              nav.view.superview === self,
              window != nil,
              let requestedHref = referenceResourceHref(locator.href),
              let resource = nav.publication.readingOrder.first(where: {
                  referenceResourceHref($0.url())?.isEquivalentTo(requestedHref) == true
              }),
              let resourceHref = referenceResourceHref(resource.url()) else {
            return false
        }

        var target = locator
        target.href = resourceHref
        if target.locations.fragments.isEmpty,
           let fragment = URLComponents(string: locator.href.string)?.fragment,
           !fragment.isEmpty {
            target.locations.fragments = [fragment]
        }
        // A bare TOC resource means its beginning, not any page in that chapter.
        let isChapterStart = target.locations.fragments.isEmpty &&
            target.locations.position == nil &&
            target.locations.totalProgression == nil &&
            target.locations.otherLocations.isEmpty &&
            (target.text.highlight?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
        let progression = target.locations.progression ?? (isChapterStart ? 0.0 : nil)
        guard let script = referenceVisibilityScript(
            target: target,
            resources: nav.publication.readingOrder.map { $0.url().string },
            progression: progression
        ) else { return false }
        if visibilityOnly {
            return await isReferenceVisible(nav: nav, target: target, script: script, progression: progression)
        }

        let id = UUID()
        return await withCheckedContinuation { continuation in
            referenceNavigationID = id
            referenceNavigationCompletion = { continuation.resume(returning: $0) }
            // Do not use a task-group race here: a WebKit await may ignore
            // cancellation, and a group would then keep its caller pending.
            referenceNavigationTimeout = Task { @MainActor [weak self] in
                do { try await Task.sleep(nanoseconds: 8_000_000_000) } catch { return }
                self?.finishReferenceNavigation(id: id, success: false)
            }
            referenceNavigationTask = Task { @MainActor [weak self] in
                guard let self else { return }
                if await isReferenceVisible(nav: nav, target: target, script: script, progression: progression) {
                    finishReferenceNavigation(id: id, success: true)
                    return
                }
                guard !Task.isCancelled, referenceNavigationID == id, navigator === nav else { return }
                let previousRevision = displayedLocatorRevision
                guard await nav.go(to: target, options: NavigatorGoOptions(animated: false)) else {
                    finishReferenceNavigation(id: id, success: false)
                    return
                }
                while !Task.isCancelled && referenceNavigationID == id && navigator === nav {
                    if await isReferenceVisible(
                        nav: nav, target: target, script: script,
                        progression: progression, afterRevision: previousRevision
                    ) {
                        finishReferenceNavigation(id: id, success: true)
                        return
                    }
                    do { try await Task.sleep(nanoseconds: 50_000_000) } catch { return }
                }
                finishReferenceNavigation(id: id, success: false)
            }
        }
    }

    private func isReferenceVisible(
        nav: EPUBNavigatorViewController,
        target: Locator,
        script: String,
        progression: Double?,
        afterRevision: Int? = nil
    ) async -> Bool {
        guard let displayed = displayedLocator,
              referenceResourceHref(displayed.href)?.isEquivalentTo(target.href) == true else { return false }
        let revision = displayedLocatorRevision
        let result = await nav.evaluateJavaScript(script)
        guard window != nil, navigator === nav, displayedLocatorRevision == revision,
              case .success(let value) = result,
              let measurement = value as? [String: Any] else { return false }
        if let visible = measurement["visible"] as? Bool { return visible }
        // Only actual location-change callbacks supply the displayed progression.
        // Readium can expose the requested locator as current while loading it.
        if let afterRevision, revision <= afterRevision { return false }
        guard let start = displayed.locations.progression,
              let expected = progression, expected.isFinite, (0.0...1.0).contains(expected),
              let extent = measurement["extent"] as? Double else { return false }
        let end = start + extent
        return expected >= start && (expected < end || expected == 1.0 && end >= 1.0)
    }

    private func referenceVisibilityScript(
        target: Locator,
        resources: [String],
        progression: Double?
    ) -> String? {
        guard let targetJSON = target.jsonString else { return nil }
        return #"""
            (function() {
                const target = \#(targetJSON);
                const resources = \#(javascriptStringArrayLiteral(resources));
                const progression = \#(progression.map { String($0) } ?? "null");
                const width = window.innerWidth, height = window.innerHeight;
                if (!document.body || document.readyState !== "complete" || width <= 0 || height <= 0) return null;
                const path = (href) => decodeURIComponent(new URL(href, "https://reference.invalid/").pathname);
                const current = path(window.location.href);
                // Disambiguate nested reading-order paths under the server root.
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
                const characterVisible = (node, offset) => {
                    if (node && !isRendered(node.parentElement)) return false;
                    if (!node || offset < 0 || offset >= node.length) return false;
                    const range = document.createRange();
                    range.setStart(node, offset);
                    range.setEnd(node, offset + 1);
                    return visible(range.getClientRects()[0]);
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
                        if (rect) return visible(rect);
                    }
                    const rect = element.getClientRects()[0] || { left: -1, top: -1 };
                    return rect.left >= 0 && rect.left < width && rect.top >= 0 && rect.top < height;
                };
                const locations = target.locations || {};
                const fragment = (locations.fragments || [])[0];
                if (fragment) {
                    const element = document.getElementById(fragment) ||
                        document.getElementsByName(fragment)[0];
                    return { visible: elementVisible(element) };
                }
                if (locations.domRange) {
                    const start = locations.domRange.start;
                    const element = start && document.querySelector(start.cssSelector);
                    if (!element) return { visible: false };
                    if (start.textNodeIndex === -1) return { visible: elementVisible(element) };
                    const nodes = Array.from(element.childNodes).filter((node) => node.nodeType === Node.TEXT_NODE);
                    return { visible: characterVisible(nodes[start.textNodeIndex], start.charOffset || 0) };
                }
                if (Number.isInteger(locations.textStart) && locations.textStart >= 0) {
                    let offset = locations.textStart;
                    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
                    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                        for (let index = 0; index < node.length; index++) {
                            if (/\s/.test(node.textContent[index])) continue;
                            if (offset-- === 0) return { visible: characterVisible(node, index) };
                        }
                    }
                    return { visible: false };
                }
                if (progression !== null) {
                    const scroller = document.scrollingElement || document.documentElement;
                    return { visible: null, extent: \#(props?.scrollMode == true)
                        ? height / scroller.scrollHeight : width / scroller.scrollWidth };
                }
                if (locations.cssSelector) {
                    return { visible: elementVisible(document.querySelector(locations.cssSelector)) };
                }
                return { visible: false };
            })();
        """#
    }

    func go(locator: Locator, scrollAfterNavigation: Bool = false) {
        guard let navigator else { return }
        if locator.href != navigator.currentLocation?.href {
            changingResource = true
        }
        Task {
            guard self.navigator === navigator, props?.narrationNavigationHeld != true,
                  isSameLocatorPosition(props?.locator, locator),
                  await navigator.go(to: locator, options: .animated),
                  self.navigator === navigator, props?.narrationNavigationHeld != true,
                  isSameLocatorPosition(props?.locator, locator) else { return }
            refreshNarration()
            if scrollAfterNavigation {
                await self.scrollFragmentIntoView(locator: locator)
            }
        }
    }

    func decorateHighlights() {
        let decorations = props!.highlights.map { highlight in
            let style = Decoration.Style.highlight(tint: highlight.color, isActive: true)
            return Decoration(
                id: highlight.id,
                locator: highlight.locator,
                style: style
            )
        }
        navigator?.apply(decorations: decorations, in: "highlights")
    }

    private func clearNarration() {
        layer.sublayerTransform = CATransform3DIdentity
        // Adjacent spreads are preloaded and may become visible during a swipe.
        cueRevision += 1
        for document in documents.allObjects {
            document.evaluateJavaScript("""
                if (globalThis.storyteller) {
                    storyteller.cueRevision = \(cueRevision);
                    storyteller.clearCue?.();
                }
                """, completionHandler: nil)
        }
    }

    func refreshNarration() {
        guard let props, let nav = navigator else { return }
        if props.readingStyle.sheetTop == nil && !CATransform3DIsIdentity(layer.sublayerTransform) {
            layer.sublayerTransform = CATransform3DIdentity
        }
        cueRevision += 1
        let revision = cueRevision
        guard props.narrationEnabled, !props.narrationNavigationHeld, !props.cueScript.isEmpty else { return }
        let bookId = props.bookId
        Task { @MainActor [weak self] in
            let playing = props.isPlaying
            let show = playing || props.readingStyle.keepPaused
            let clip = show ? await AudiobookPlayerActor.shared.narrationClip(for: bookId, playing: playing) : nil
            guard let self, self.cueRevision == revision, self.navigator === nav else { return }
            let href = clip.flatMap { RelativeURL(epubHREF: $0.textResource)?.string }
            var config: [String: Any] = [
                "style": props.readaloudDecoratorStyle,
                "color": String(format: "#%06x", props.readaloudColor.rawValue),
                "intensity": props.readingStyle.intensity,
                "focus": props.readingStyle.focus,
                "foreground": String(format: "#%06x", props.foreground.rawValue),
                "background": String(format: "#%06x", props.background.rawValue)
            ]
            if let top = props.readingStyle.sheetTop, bounds.height > 0 {
                let available = top - 8 - convert(bounds, to: nil).minY
                config["visibleHeight"] = max(0, min(1, available / bounds.height))
            }
            guard let data = try? JSONSerialization.data(withJSONObject: config),
                  let json = String(data: data, encoding: .utf8) else { return }
            // Readium may still have the outgoing spread selected during a jump.
            // Match against the link assigned to this document, not the requested locator.
            let result = await nav.evaluateJavaScript("""
                (() => {
                    if (!globalThis.storyteller?.cue || storyteller.cueRevision > \(revision)) return;
                    storyteller.cueRevision = \(revision);
                    const here = storyteller.matchesResource(\(href.map(javascriptStringLiteral) ?? "null"));
                    const id = here ? \(clip.map { javascriptStringLiteral($0.fragmentId) } ?? "null") : null;
                    const { visible, lift } = storyteller.showCue(id, \(playing), \(json));
                    const page = visible && \(playing && !props.scrollMode) ? storyteller.getFragmentPageProportion(id) : null;
                    return { ...page, lift };
                })();
                """)
            guard cueRevision == revision, case .success(let value) = result,
                  let measurement = value as? [String: Any] else { return }
            if props.readingStyle.sheetTop != nil {
                let lift = (measurement["lift"] as? NSNumber)?.doubleValue ?? 0
                layer.sublayerTransform = CATransform3DMakeTranslation(0, -CGFloat(min(1, max(0, lift))) * bounds.height, 0)
            }
            guard let clip, measurement["crossesPage"] as? Bool == true,
                  let progress = measurement["proportionOnCurrentPage"] as? Double else { return }

            await AudiobookPlayerActor.shared.scheduleClipEvent(for: bookId, clip: clip, fragmentProgress: progress) { [weak self] in
                Task { @MainActor in
                    guard let self, self.cueRevision == revision,
                          let measurement = await self.getFragmentPageProportion(fragmentId: clip.fragmentId, href: href),
                          measurement["crossesPage"] as? Bool == true,
                          await AudiobookPlayerActor.shared.isPlayingClip(for: bookId, clip: clip),
                          self.cueRevision == revision else { return }
                    await self.navigator?.goForward()
                }
            }
        }
    }

    func scrollFragmentIntoView(locator: Locator) async {
        guard let id = locator.locations.fragments.first else {
            return
        }

        guard let idData = try? JSONEncoder().encode(id),
              let idJson = String(data: idData, encoding: .utf8) else {
            return
        }

        _ = await navigator?.evaluateJavaScript("""
            (function() {
                if (!globalThis.storyteller?.matchesResource(\(javascriptStringLiteral(locator.href.string)))) return false;
                const element = document.getElementById(\(idJson));
                return storyteller.scrollElementIntoView(element);
            })();
        """)
    }

    func isAtScrollBoundary(end: Bool) async -> Bool {
        guard let navigator else { return false }

        let boundaryCheck: String
        if end {
            boundaryCheck = "scroller.scrollTop >= maxScrollTop - tolerance"
        } else {
            boundaryCheck = "scroller.scrollTop <= tolerance"
        }

        let result = await navigator.evaluateJavaScript("""
            (function() {
                const scroller = document.scrollingElement || document.documentElement;
                const viewportHeight = window.innerHeight;
                const maxScrollTop = Math.max(0, scroller.scrollHeight - viewportHeight);
                const tolerance = 1;

                return \(boundaryCheck);
            })();
        """)

        switch result {
        case .success(let value):
            return (value as? Bool) ?? false
        case .failure(let e):
            print(e)
            return false
        }
    }

    func scrollCurrentResource(goForward: Bool) async {
        guard let navigator else { return }

        let direction = goForward ? 1 : -1
        _ = await navigator.evaluateJavaScript("""
            (function() {
                const scroller = document.scrollingElement || document.documentElement;
                const viewportHeight = window.innerHeight;
                const maxScrollTop = Math.max(0, scroller.scrollHeight - viewportHeight);
                const delta = Math.max(96, viewportHeight * 0.65) * \(direction);
                const targetScrollTop = Math.min(maxScrollTop, Math.max(0, scroller.scrollTop + delta));

                if (Math.abs(targetScrollTop - scroller.scrollTop) < 1) return false;

                try {
                    scroller.scrollTo({ top: targetScrollTop, behavior: 'smooth' });
                } catch (_) {
                    scroller.scrollTop = targetScrollTop;
                }

                return true;
            })();
        """)
    }

    fileprivate func isScrollProgressionVisible(progression: Double) async -> Bool? {
        guard let navigator else { return nil }

        let result = await navigator.evaluateJavaScript("""
            (function() {
                const scroller = document.scrollingElement || document.documentElement;
                const viewportHeight = window.innerHeight;
                const visibleTopProgression = scroller.scrollHeight > 0
                    ? scroller.scrollTop / scroller.scrollHeight
                    : 0;
                const visibleBottomProgression = scroller.scrollHeight > 0
                    ? (scroller.scrollTop + viewportHeight) / scroller.scrollHeight
                    : 1;

                return \(progression) >= visibleTopProgression &&
                    \(progression) <= visibleBottomProgression;
            })();
        """)

        switch result {
        case .success(let value):
            return value as? Bool
        case .failure(let e):
            print(e)
            return nil
        }
    }

    fileprivate func isPagedProgressionVisible(
        currentLocator: Locator,
        progression: Double
    ) async -> Bool? {
        guard let navigator else { return nil }

        let result = await navigator.evaluateJavaScript("""
            (function() {
                const maxScreenX = window.innerWidth;

                function snapOffset(offset) {
                    const value = offset + 1;

                    return value - (value % maxScreenX);
                }

                const documentWidth = document.scrollingElement.scrollWidth;
                const currentPageStart = snapOffset(documentWidth * \(currentLocator.locations.progression ?? 0.0));
                const currentPageEnd = currentPageStart + maxScreenX;
                return \(progression) * documentWidth >= currentPageStart &&
                    \(progression) * documentWidth < currentPageEnd;
            })();
        """)

        switch result {
        case .success(let value):
            return value as? Bool
        case .failure(let e):
            print(e)
            return nil
        }
    }

    func getFragmentPageProportion(fragmentId: String, href: String? = nil) async -> [String: Any]? {
        guard let navigator = navigator else { return nil }

        let result = await navigator.evaluateJavaScript("""
            (function() {
                const href = \(href.map(javascriptStringLiteral) ?? "null");
                if (href && !storyteller.matchesResource(href)) return null;
                return storyteller.getFragmentPageProportion(\(javascriptStringLiteral(fragmentId)));
            })();
        """)

        switch result {
        case .success(let value):
            guard let dict = value as? [String: Any] else { return nil }
            return dict
        case .failure(let e):
            print(e)
            return nil
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let navigatorView = navigator?.view, navigatorView.frame != bounds else { return }
        navigatorView.frame = bounds
    }

    func findOnPage(locator: Locator) {
        layoutBehavior().findOnPage(on: self, locator: locator)
    }

    fileprivate func findOnPageInScrollLayout(locator: Locator) {
        guard let epubNav = navigator else {
            return
        }

        let bookmarkCandidates = props!.bookmarks.enumerated().compactMap { index, bookmark -> [String: Any]? in
            guard bookmark.href.isEquivalentTo(locator.href) else {
                return nil
            }

            var candidate: [String: Any] = ["index": index]
            if let fragment = bookmark.locations.fragments.first {
                candidate["fragment"] = fragment
            }
            if let progression = bookmark.locations.progression {
                candidate["progression"] = progression
            }
            return candidate
        }

        guard let bookmarksData = try? JSONSerialization.data(withJSONObject: bookmarkCandidates),
              let bookmarksJson = String(data: bookmarksData, encoding: .utf8) else {
            onBookmarksActivate(["activeBookmarks": []])
            return
        }

        Task {
            let result = await epubNav.evaluateJavaScript("""
                (function() {
                    const bookmarks = \(bookmarksJson);
                    const scroller = document.scrollingElement || document.documentElement;
                    const viewportHeight = window.innerHeight;
                    const visibleTopProgression = scroller.scrollHeight > 0
                        ? scroller.scrollTop / scroller.scrollHeight
                        : 0;
                    const visibleBottomProgression = scroller.scrollHeight > 0
                        ? (scroller.scrollTop + viewportHeight) / scroller.scrollHeight
                        : 1;

                    return bookmarks.filter((bookmark) => {
                        if (bookmark.fragment) {
                            const element = document.getElementById(bookmark.fragment);
                            if (element) {
                                const rects = Array.from(element.getClientRects());
                                const visibleRects = rects.length > 0 ? rects : [element.getBoundingClientRect()];
                                const isVisible = visibleRects.some((rect) => {
                                    const isVerticallyVisible = rect.bottom >= 0 && rect.top <= viewportHeight;
                                    const isHorizontallyVisible = rect.right >= 0 && rect.left <= window.innerWidth;
                                    return isVerticallyVisible && isHorizontallyVisible;
                                });

                                if (isVisible) return true;
                            }
                        }

                        if (typeof bookmark.progression === 'number') {
                            return bookmark.progression >= visibleTopProgression &&
                                bookmark.progression <= visibleBottomProgression;
                        }

                        return false;
                    }).map((bookmark) => bookmark.index);
                })();
            """)

            switch result {
            case .failure(let e):
                print(e)
                self.onBookmarksActivate(["activeBookmarks": []])
            case .success(let anyValue):
                guard let value = anyValue as? [NSNumber] else {
                    self.onBookmarksActivate(["activeBookmarks": []])
                    return
                }

                let activeIndexes = Set(value.map(\.intValue))
                let found = self.props!.bookmarks.enumerated().compactMap { index, bookmark in
                    activeIndexes.contains(index) ? bookmark : nil
                }

                self.onBookmarksActivate(["activeBookmarks": found.map(\.json)])
            }
        }
    }

    fileprivate func findOnPageInPagedLayout(locator: Locator) {
        guard let epubNav = navigator else {
            return
        }

        guard let currentProgression = locator.locations.progression else {
            return
        }

        let joinedProgressions = props!.bookmarks
            .filter { $0.href.isEquivalentTo(locator.href) }
            .compactMap(\.locations.progression)
            .map { "\($0)" }
            .joined(separator: ",")

        let jsProgressionsArray = "[\(joinedProgressions)]"

        Task {
            let result = await epubNav.evaluateJavaScript("""
            (function() {
                const maxScreenX = window.innerWidth;

                function snapOffset(offset) {
                    const value = offset + 1;

                    return value - (value % maxScreenX);
                }

                const documentWidth = document.scrollingElement.scrollWidth;
                const currentPageStart = snapOffset(documentWidth * \(currentProgression));
                const currentPageEnd = currentPageStart + maxScreenX;
                return \(jsProgressionsArray).filter((progression) =>
                    progression * documentWidth >= currentPageStart &&
                    progression * documentWidth < currentPageEnd
                );
            })();
        """)
            switch result {
            case .failure(let e):
                print(e)
                self.onBookmarksActivate(["activeBookmarks": []])
            case .success(let anyValue):
                guard let value = anyValue as? [Double] else {
                    self.onBookmarksActivate(["activeBookmarks": []])
                    return
                }

                let found = self.props!.bookmarks.filter {
                    guard let progression = $0.locations.progression else {
                        return false
                    }
                    return value.contains(progression)
                }

                self.onBookmarksActivate(["activeBookmarks": found.map(\.json)])
            }
        }
    }
}

extension EPUBView: UIGestureRecognizerDelegate {
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        true
    }
}

extension EPUBView: WKScriptMessageHandler {
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) -> Void {
        Task {
            switch message.name {
                case "storytellerDoubleClick":
                    guard let tap = message.body as? [String: String],
                          let fragment = tap["fragment"], let token = tap["token"],
                          let resourcePath = tap["resource"]?.removingPercentEncoding,
                          let nav = navigator, let bookId = props?.bookId,
                          let currentHref = nav.currentLocation?.href else { return }
                    // As with reference navigation, disambiguate identically named
                    // resources at different depths under the server's URL prefix.
                    var sourceHref: AnyURL?
                    var bestLength = 0
                    for link in nav.publication.readingOrder {
                        let href = link.url()
                        guard let path = URLComponents(string: href.string)?.percentEncodedPath.removingPercentEncoding else {
                            continue
                        }
                        let suffix = path.hasPrefix("/") ? path : "/" + path
                        if suffix.count > bestLength && resourcePath.hasSuffix(suffix) {
                            sourceHref = href
                            bestLength = suffix.count
                        }
                    }
                    guard let sourceHref, sourceHref.isEquivalentTo(currentHref),
                          let locator = try? await BookService.shared.getLocatorFor(
                              bookId: bookId, href: sourceHref.string, fragment: fragment
                          ) else { return }
                    // Only the current WebView can confirm this exact tap on
                    // the still-visible page after the asynchronous clip lookup.
                    let revision = displayedLocatorRevision
                    let confirmed = await nav.evaluateJavaScript(
                        "globalThis.storyteller?.sentenceTaps?.isCurrent(\(javascriptStringLiteral(token))) === true"
                    )
                    guard navigator === nav, props?.bookId == bookId,
                          revision == displayedLocatorRevision,
                          let currentHref = nav.currentLocation?.href, sourceHref.isEquivalentTo(currentHref),
                          case .success(let result) = confirmed, (result as? Bool) == true else { return }

                    self.onDoubleTouch(locator.json)
                case "storytellerSelectionCleared":
                    onSelection(["cleared": true])
                case "storytellerNavPrev":
                    await self.layoutBehavior().goBackwardFromScript(on: self)
                case "storytellerNavNext":
                    await self.layoutBehavior().goForwardFromScript(on: self)
                case "storytellerMiddleTouch":
                    self.onMiddleTouch()
                case "storytellerLayoutReady":
                    guard let document = message.webView, message.frameInfo.isMainFrame else { return }
                    if !documents.contains(document) {
                        documents.add(document)
                        applyMargins(to: document)
                    }
                    refreshNarration()
                case "storytellerInitialLocatorReady":
                    await self.emitInitialCurrentLocatorIfReady()
                default:
                    return
            }
        }
    }
}

extension EPUBView: EPUBNavigatorDelegate {
    func navigatorContentInset(_ navigator: VisualNavigator) -> UIEdgeInsets? {
        return .zero
    }

    func navigator(_ navigator: any SelectableNavigator, shouldShowMenuForSelection selection: Selection) -> Bool {
        onSelection(["x": selection.frame?.midX as Any, "y": selection.frame?.minY as Any, "locator": selection.locator.json])
        return false
    }

    func navigator(_ navigator: EPUBNavigatorViewController, setupUserScripts userContentController: WKUserContentController) {

        guard let props else { return }
        let fragments = props.locator.map { BookService.shared.getFragments(for: props.bookId, locator: $0) } ?? []

        let jsFragmentsArray = javascriptStringArrayLiteral(fragments.map(\.fragmentId))
        let initialLocatorHref = javascriptStringLiteral(props.locator?.href.string ?? "")

        var scriptSource = """
            globalThis.storyteller ??= {};
            storyteller.cue = (\(props.cueScript.isEmpty ? "null" : props.cueScript));
            storyteller.showCue = (id, playing, config) => {
                const element = id && document.getElementById(id);
                let shown, lift = 0;
                const update = () => {
                    const visible = storyteller.isVisible(element);
                    if (shown !== visible) lift = storyteller.cue(visible ? id : null, playing, config);
                    shown = visible;
                };
                storyteller.clearCue = () => {
                    storyteller.updateCue = null;
                    storyteller.cue(null, false, config);
                    storyteller.clearCue = null;
                };
                storyteller.updateCue = element ? update : null;
                update();
                return { visible: shown, lift };
            };
            storyteller.matchesResource = (href) => {
                const current = globalThis.readium?.link?.href;
                if (!current || !href) return false;
                const path = (value) => decodeURIComponent(new URL(value, "https://reference.invalid/").pathname);
                return path(current) === path(href);
            };
            \(sentenceTapScript)((fragment, resource, token) =>
                window.webkit.messageHandlers.storytellerDoubleClick.postMessage({ fragment, resource, token }));

            storyteller.observer = new IntersectionObserver((entries) => {
                entries.forEach((entry) => {
                    if (entry.isIntersecting) {
                        entry.target.addEventListener('touchend', storyteller.sentenceTaps.end, { passive: false });
                    } else {
                        entry.target.removeEventListener('touchend', storyteller.sentenceTaps.end);
                    }
                });
            }, { threshold: [0] });

            document.addEventListener('click', (event) => {
                if (event.target.closest('a')) return;
                if (event.clientX <= window.innerWidth * 0.2) {
                    window.webkit.messageHandlers.storytellerNavPrev.postMessage(null);
                } else if (event.clientX >= window.innerWidth * 0.8) {
                    window.webkit.messageHandlers.storytellerNavNext.postMessage(null);
                } else {
                    window.webkit.messageHandlers.storytellerMiddleTouch.postMessage(null);
                }
            })

            document.addEventListener('selectionchange', () => {
                if (document.getSelection().isCollapsed) {
                    window.webkit.messageHandlers.storytellerSelectionCleared.postMessage(null);
                }
            });

            storyteller.isEntirelyOnScreen = function isEntirelyOnScreen(element) {
                const rects = element.getClientRects()
                return Array.from(rects).every((rect) => {
                    const isVerticallyWithin = rect.bottom >= 0 && rect.top <= window.innerHeight;
                    const isHorizontallyWithin = rect.right >= 0 && rect.left <= window.innerWidth;
                    return isVerticallyWithin && isHorizontallyWithin;
                });
            }

            storyteller.isVisible = (element) => !!element && Array.from(element.getClientRects()).some(rect =>
                rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.left < innerWidth &&
                rect.bottom > 0 && rect.top < innerHeight);

            storyteller.notifyInitialLocatorReady = function notifyInitialLocatorReady(expectedHref) {
                let posted = false;

                const decode = (value) => {
                    try {
                        return decodeURIComponent(value);
                    } catch (_) {
                        return value;
                    }
                };

                const currentResourceMatches = () => {
                    const expected = decode(expectedHref.split("#")[0]).replace(/^\\/+/, "");
                    if (!expected) return true;

                    const pageHref = decode(window.location.href.split("#")[0]);
                    return pageHref.endsWith(expected) || pageHref.endsWith(`/${expected}`);
                };

                if (!currentResourceMatches()) return;

                const post = () => {
                    if (posted) return;
                    posted = true;

                    window.webkit.messageHandlers.storytellerInitialLocatorReady.postMessage(null);
                };

                // Readium's scrollTo* helpers mutate scroll state synchronously.
                // Wait two frames so WebKit has a layout/paint opportunity before
                // Swift measures whether the original prop locator is visible.
                const postAfterLayout = () => requestAnimationFrame(() => requestAnimationFrame(post));

                const wrapInitialNavigationFunction = (name) => {
                    if (!globalThis.readium || typeof readium[name] !== "function") return;
                    if (readium[name].storytellerInitialLocatorReadyWrapped) return;

                    const original = readium[name];
                    const wrapped = function(...args) {
                        const result = original.apply(this, args);
                        postAfterLayout();
                        return result;
                    };
                    wrapped.storytellerInitialLocatorReadyWrapped = true;
                    readium[name] = wrapped;
                };

                wrapInitialNavigationFunction("scrollToId");
                wrapInitialNavigationFunction("scrollToLocator");
                wrapInitialNavigationFunction("scrollToPosition");
            }

            storyteller.notifyInitialLocatorReady(\(initialLocatorHref));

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

                try {
                    scroller.scrollTo({ top: targetScrollTop, behavior: 'smooth' });
                } catch (_) {
                    scroller.scrollTop = targetScrollTop;
                }
                return true;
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

                if (firstVisibleFragmentId === null) return null;

                return {
                    href: "#",
                    type: "application/xhtml+xml",
                    locations: {
                        cssSelector: `#${firstVisibleFragmentId}`,
                        fragments: [firstVisibleFragmentId]
                    },
                    text: {
                        highlight: document.getElementById(firstVisibleFragmentId).textContent,
                    },
                };
            }

            storyteller.fragmentIds = \(jsFragmentsArray);
            storyteller.fragmentIds.forEach((id) => {
                const element = document.getElementById(id);
                if (element) storyteller.observer.observe(element);
            });

            storyteller.getFragmentPageProportion = function getFragmentPageProportion(fragmentId) {
                const element = document.getElementById(fragmentId);
                if (!element) return null;

                const rects = Array.from(element.getClientRects());
                if (rects.length === 0) return null;

                const viewportWidth = window.innerWidth;
                let visibleWidth = 0;
                let precedingWidth = 0;
                let totalWidth = 0;
                let overflowsRight = false;

                for (const rect of rects) {
                    totalWidth += rect.width;
                    precedingWidth += Math.min(rect.width, Math.max(0, -rect.left));

                    if (rect.right > viewportWidth) {
                        overflowsRight = true;
                    }

                    if (rect.left >= 0 && rect.right <= viewportWidth) {
                        visibleWidth += rect.width;
                    } else if (rect.left < viewportWidth && rect.right > 0) {
                        const visibleLeft = Math.max(rect.left, 0);
                        const visibleRight = Math.min(rect.right, viewportWidth);
                        visibleWidth += visibleRight - visibleLeft;
                    }
                }

                if (visibleWidth === 0) return null;

                const proportion = (precedingWidth + visibleWidth) / totalWidth;
                return { crossesPage: overflowsRight, proportionOnCurrentPage: proportion };
            }

            if (readium.isReflowable) {
                const style = document.createElementNS("http://www.w3.org/1999/xhtml", "style");
                style.textContent = `
                    html:root[style*="--USER__view"] body {
                        padding-left: calc(var(--RS__pageGutter) + min(var(--st-left), 15%)) !important;
                        padding-right: calc(var(--RS__pageGutter) + min(var(--st-right), 15%)) !important;
                    }
                    html:root[style*="readium-paged-on"]:is([style*="--USER__colCount: 1"],
                        [style*="--USER__colCount:1"], [style*="--USER__colCount: 2"], [style*="--USER__colCount:2"]) {
                        column-width: auto !important;
                        column-count: var(--USER__colCount) !important;
                    }
                `;
                document.head.appendChild(style);
                const body = document.body;
                const ready = () => window.webkit.messageHandlers.storytellerLayoutReady.postMessage(null);
                // Anchor a character from the visible page, not a saved locator that
                // may still point at narration while the reader is browsing.
                let anchor, pending, scrollTimer;
                const remember = () => {
                    if (pending || !window.innerWidth || !window.innerHeight) return;
                    const columns = parseInt(getComputedStyle(document.documentElement).columnCount) || 1;
                    const mark = document.querySelector("[data-st-speaking]");
                    const line = mark && Array.from(mark.getClientRects()).find(rect =>
                        rect.right > 0 && rect.left < innerWidth && rect.bottom > 0 && rect.top < innerHeight);
                    const range = line
                        ? document.caretRangeFromPoint(line.left + 1, Math.max(1, line.top + 1))
                        : document.caretRangeFromPoint(innerWidth / (columns * 2), 12);
                    if (range?.startContainer.nodeType === Node.TEXT_NODE && range.startOffset < range.startContainer.length) {
                        range.setEnd(range.startContainer, range.startOffset + 1);
                    }
                    const rect = range?.getBoundingClientRect();
                    anchor = rect && rect.height && rect.bottom > 0 && rect.top < innerHeight
                        ? { range, top: rect.top } : null;
                };
                const restore = () => {
                    cancelAnimationFrame(pending);
                    pending = requestAnimationFrame(() => {
                        pending = null;
                        if (anchor) {
                            const rect = anchor.range.getBoundingClientRect();
                            if (document.documentElement.style.getPropertyValue("--USER__view").trim() === "readium-scroll-on") {
                                window.scrollBy(0, rect.top - anchor.top);
                            } else if (innerWidth && (rect.left < 0 || rect.left >= innerWidth)) {
                                window.scrollTo(Math.floor((scrollX + rect.left) / innerWidth) * innerWidth, 0);
                            }
                        }
                        remember();
                        ready();
                    });
                };
                window.addEventListener("scroll", () => {
                    storyteller.updateCue?.();
                    clearTimeout(scrollTimer);
                    scrollTimer = setTimeout(remember, 80);
                }, { passive: true });
                window.addEventListener("resize", restore);
                const setProperties = readium.setCSSProperties;
                readium.setCSSProperties = (properties) => {
                    remember();
                    setProperties(properties);
                    restore();
                };
                storyteller.setMargins = (left, right) => {
                    if (body.style.getPropertyValue("--st-left") === left + "px" &&
                        body.style.getPropertyValue("--st-right") === right + "px") return;
                    remember();
                    body.style.setProperty("--st-left", left + "px");
                    body.style.setProperty("--st-right", right + "px");
                    restore();
                };
                body.style.setProperty("--st-left", "\(props.marginLeft)px");
                body.style.setProperty("--st-right", "\(props.marginRight)px");
                window.addEventListener("load", () => { remember(); ready(); });
            }
        """

        if traitCollection.userInterfaceIdiom == .phone {
            scriptSource += """

                const wideReadingColumns = document.createElementNS("http://www.w3.org/1999/xhtml", "style");
                wideReadingColumns.textContent = "@media screen and (min-width: 35em){html:root{--RS__colWidth:20em;--RS__colCount:2;}}";
                document.head.appendChild(wideReadingColumns);

                """
        }

        userContentController.addUserScript(WKUserScript(source: scriptSource, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        userContentController.add(self, name: "storytellerDoubleClick")
        userContentController.add(self, name: "storytellerNavPrev")
        userContentController.add(self, name: "storytellerNavNext")
        userContentController.add(self, name: "storytellerMiddleTouch")
        userContentController.add(self, name: "storytellerSelectionCleared")
        userContentController.add(self, name: "storytellerInitialLocatorReady")
        userContentController.add(self, name: "storytellerLayoutReady")
    }

    func navigator(_ navigator: ReadiumNavigator.Navigator, presentError error: ReadiumNavigator.NavigatorError) {
        self.onError(["errorDescription": error.localizedDescription as Any])
    }

    func navigator(_ navigator: Navigator, locationDidChange locator: Locator) {
        guard let navigator = navigator as? EPUBNavigatorViewController, self.navigator === navigator else { return }
        let resourceChanged = displayedLocator?.href != locator.href
        displayedLocator = locator
        displayedLocatorRevision += 1
        if resourceChanged && props?.narrationEnabled == true { clearNarration() }
        if resourceChanged || props?.scrollMode != true { refreshNarration() }
        let shouldSkipLocatorEmission = initialLocatorEmissionInProgress

        findOnPage(locator: locator)
        Task {
            if resourceChanged || changingResource {
                changingResource = false

                let fragments = BookService.shared.getFragments(for: props!.bookId, locator: locator)

                let jsFragmentsArray = javascriptStringArrayLiteral(fragments.map(\.fragmentId))


                await navigator.evaluateJavaScript("""
                storyteller.fragmentIds = \(jsFragmentsArray);
                storyteller.fragmentIds.forEach((id) => {
                    const element = document.getElementById(id);
                    if (element) storyteller.observer.observe(element);
                });
            """)
            }

            guard !shouldSkipLocatorEmission else {
                return
            }

            await self.emitCurrentLocator()
        }
    }

    func navigator(_ navigator: Navigator, shouldNavigateToNoteAt link: ReadiumShared.Link, content: String, referrer: String?) -> Bool {
        onShowFootnote(["content": content])
        return false
    }
}
