# X-Ray Test Plan

Manual QA for the mobile reader's offline, spoiler-safe book index, selection
card, and sentence navigation. Android list/detail rendering has been walked on
an emulator; the fixes below still need their targeted device checks.

## Device Matrix

- Android phone and Fire HD 10/HD 8 class tablet; portrait and landscape.
- iPhone and iPad, including narrow iPad split view.
- TalkBack on Android and VoiceOver on Apple.
- Paginated and scroll reader layouts; Day, Sepia, and Night themes; larger
  system text.

## Setup

- Use a server book with a generated X-Ray and multiple chapters, including a
  character whose name or identity changes later in the story.
- Keep both its readaloud and plain ebook editions available. Include an
  entity with many mentions for scrolling checks.
- Also use a book without X-Ray, and a standalone audiobook that has an ebook
  in the same book record.
- Know the passage-end visibility stamps of an alias and fact, and the fact's
  separate source sentence (`sentence`, rather than its visibility stamp `at`).
- Include a cached schema-1 book whose old fact paraphrases a named sentence,
  and a newly indexed book. Use disposable fixtures for malformed citations;
  do not regenerate the library to test the change.

## Run These First

- [ ] Download the X-Ray book, open it, and tap the toolbar's X-Ray icon.
- [ ] Expected: on a fresh session the sheet opens on This page. Entries,
      descriptions, aliases, facts and mentions stop at the last complete
      visible sentence. Check a character appearing in chapters 1 through 8:
      in chapter 1, neither later headings nor later mentions should appear.
- [ ] Select a known character name, then tap X-Ray in the selection toolbar.
- [ ] Expected: a compact card appears beside the selection, the native
      selection handles disappear, and **Sources and mentions** (or **All
      mentions** when there are no facts) opens the selected entry.
- [ ] In airplane mode, note the first visible sentence. Tap an older mention,
      reopen X-Ray, then tap another mention.
- [ ] Expected: each passage opens on the first tap, the sheet closes, and the
      chosen sentence appears briefly. **Return** goes back to the original
      passage and does not save the preview as reading progress.
- [ ] Repeat in a landscape spread and in continuous scroll. Confirm the
      original reading sentence is visible, not just the same chapter or page
      number.
- [ ] Start readaloud listening and open X-Ray as the spoken sentence changes.
- [ ] Expected: in the audio player, Just now ends at the spoken sentence.
      Standalone audiobook playback has no X-Ray button or tab, even if the
      book also has an ebook.
- [ ] In the reading view, start narration, scroll away, and open X-Ray.
      Leave it open while audio advances to another page or chapter.
- [ ] Expected: This page stays on the visible page at opening. Entries,
      counts and details do not change under a finger. Tap **Use current page**
      to follow the new page without changing playback. Closing and reopening
      also takes a fresh measurement.
- [ ] Check a sentence that crosses the bottom edge. Its unseen ending and any
      facts it reveals must not appear. With an unavailable measurement or
      mismatched text length, check for a verified sentence in that resource
      or only earlier sections, never guessed progress or a later chapter.
- [ ] On Android, use a plain ebook whose prose follows a long contents list in
      the same spine document. Check X-Ray before and after several page turns.
- [ ] Expected: `textStart`, `textEnd`, and `textLength` appear in its locator,
      and This page ends at the last complete visible sentence, not several pages
      ahead due to layout progression.
- [ ] Repeat in scroll mode, with a two-page landscape spread, and after
      changing font size. Select a known name on the measured page.
- [ ] Expected: the end includes the last text visible anywhere in the viewport;
      selection lookup cannot expand it using layout progression. After settling
      on a page, locators stop emitting rather than entering an update loop.

## Availability And Offline Cache

- [ ] Open the book without X-Ray after viewing X-Ray in another book.
- [ ] Expected: there is no X-Ray icon or tab; the normal navigation button
      opens one of the existing three tabs rather than an unavailable X-Ray tab.
- [ ] Open a valid X-Ray file containing zero entities.
- [ ] Expected: no X-Ray toolbar button, navigation tab, or selection action.
- [ ] Download a book with X-Ray while online, then disconnect and reopen it.
- [ ] Expected: the cached index works without a network-error prompt.
- [ ] Make the server return 404 or fail the next X-Ray request.
- [ ] Expected: an existing local copy remains available and a missing copy
      remains unobtrusive; reading and downloads still work.
- [ ] Regenerate the server index, reopen the book online, and compare its
      updated entries. If inspecting requests, verify bearer authorization and
      If-None-Match/304 behavior without recording the token.
- [ ] With ebook and readaloud both downloaded, remove one; also cancel a new
      audiobook download while an ebook/readaloud is already downloaded.
- [ ] Expected: the surviving text download retains its working X-Ray cache.
- [ ] Remove the final ebook/readaloud download, then test whole-book removal.
- [ ] Expected: all X-Ray JSON generations and metadata are removed; an
      audiobook-only download does not keep the text index alive.
- [ ] With a controlled test response, serve an unsupported `schemaVersion`,
      then reopen the book repeatedly without changing its ETag.
- [ ] Expected: X-Ray remains hidden, the unsupported schema and ETag stay in
      the small metadata file, and subsequent requests send If-None-Match/304
      without downloading or parsing the full index again.
- [ ] Interrupt a cache write between the new JSON and its metadata commit.
- [ ] Expected: after restarting, the previous JSON and its ETag still belong
      together; an interrupted generation cannot publish a mismatched ETag.

## Scopes And Entity Details

- [ ] Check This page, This chapter, and Book so far.
- [ ] Expected: This page lists entities mentioned in the captured range.
      Counts in the list match the selected scope; the detail card shows the
      full history through the captured page, never subsequent pages.
      In the audio player, Just now uses the last 40 sentences instead.
      This chapter and Book so far never widen the spoiler boundary.
- [ ] Choose a page with no entries and toggle each type filter.
- [ ] Expected: This page does not silently expand to other pages. Tapping the
      active type again restores all types.
- [ ] Close and reopen the sheet.
- [ ] Expected: the last tab and scope are remembered for this app session.
- [ ] Open an entity's detail view, inspect aliases, description, and Key facts,
      then scroll a list containing thousands of mentions.
- [ ] Expected: scrolling stays responsive; sentence text is grouped by chapter
      title, using Section numbers rather than made-up chapter numbers when
      the contents are missing or ambiguous.
- [ ] After scrolling down the entity list or an entity's mentions, swipe down
      inside the list.
- [ ] Expected: the list scrolls back up and the sheet stays open.
- [ ] Expected: Key facts and Mentions are labelled sections with counts; each
      chapter heading shows how many mentions it groups; each mention shows the
      entity's name in bold.
- [ ] Toggle newest/oldest first and use All entries.
- [ ] Expected: key fact, mention and chapter order all change together, and
      TalkBack reads the button as "Sorted newest first" (or oldest) with a hint
      naming what a tap does; All entries returns to the in-tab list without
      closing the sheet.
- [ ] In an entity detail view, press Android hardware Back.
- [ ] Expected: the entity list returns inside the same sheet; a later Back
      can dismiss the sheet normally. Switching tabs leaves no detail handler.

## Spoiler Boundaries And Selection

- [ ] Stop before a known identity reveal and select its unrevealed alias.
- [ ] Expected: no X-Ray action for that alias. Other known aliases still work.
- [ ] Select the alias before and after its generated passage-end stamp.
- [ ] Expected: a measured page bounds the lookup, ignoring selection layout
      progression. Without measured offsets, lookup may include the selected
      sentence but adds no page estimate. Aliases, facts, and descriptions still
      remain hidden until their passage-end visibility stamps.
- [ ] In a book with the character Will, select ordinary lowercase "will",
      then "Will" and a known longer alias containing that name.
- [ ] Expected: the common word has no X-Ray action; proper names use the same
      case-sensitive matching and longest-alias rules as the index.
- [ ] Select earlier text after reading farther into the book.
- [ ] Expected: the card cannot reveal information from a later saved position.
- [ ] Drag the handles from a known name to an unrelated phrase and back.
- [ ] Expected: X-Ray availability tracks the live selection; tapping never
      opens stale entity data. Copy, Define, Wikipedia, and Google retain their
      existing full-selection behavior.
- [ ] Repeat on a saved highlight and with text spanning multiple lines.
- [ ] Expected: saved highlights use their own text and locator, not the current
      page's position. Unknown text has no extra action or empty toolbar space.
- [ ] Inspect the card before and after facts are revealed.
- [ ] Expected: name, type, description if available, at most two recent
      visible quotes under **Key facts · From the book**, and the visible
      mention count; no future aliases.
- [ ] Dismiss by tapping outside and by Android Back.
- [ ] Expected: the card closes without changing the reading position.

## Evidence For Key Facts

- [ ] In a newly generated index, compare each key fact with its numbered
      sentence in the EPUB. It must be the complete, named sentence, with
      only layout whitespace collapsed. A partial quote, invented paraphrase,
      wrong sentence number, or another person's sentence must not be published.
- [ ] Open the cached book offline. Include a legacy claim that contradicts
      its source. Check list previews, selection card and details.
- [ ] Expected: only the original named sentence appears as a quote, never
      the old claim. Descriptions remain separate summaries, not citations.
      Duplicate source text appears only once under Key facts.
- [ ] Try missing or blank text, a source with no matching entity mention,
      an alias not yet linked at the stamp, and a citation after the stamp.
- [ ] Expected: no such facts appear, even after the reader progresses.
      A book without any supported facts still shows its available mentions.
- [ ] In details, check **Open passage · [chapter] · Sentence [number]**.
      The number starts at 1 within the section. Without an edition target,
      the quote is still readable, labelled **Source** and disabled.
- [ ] Open a new index on an older client. Its ordinary fact row must contain
      the same sentence and navigate to it. Neither client requires a new
      schema, cache purge or library-wide regeneration.

## Sentence Navigation And Return Position

- [ ] Tap facts and mentions in the same chapter and across chapters, in both
      readaloud and plain ebook editions, with paginated and scroll layouts.
- [ ] Expected: navigation uses the open edition's resource path and media
      type. With recognized sentence IDs, readaloud targets sentence spans.
      Plain ebooks and imported read-alongs without recognized IDs open the
      exact quote. Check repeated sentences land near the indexed location and
      **Return** restores your place in both layouts.
- [ ] Tap a fact whose source sentence is earlier than its passage-end stamp.
- [ ] Expected: the fact only appears at/after its `at` stamp, but tapping it
      jumps to `sentence`, not the end of the passage.
- [ ] Repeat with escaped/non-ASCII chapter paths in both the index and open
      edition manifest. Include an unrelated filename sharing only a suffix.
- [ ] Expected: decoded full path segments match; partial filenames do not.
- [ ] Jump away first using a bookmark, highlight, or TOC item, then use X-Ray.
- [ ] Expected: X-Ray preserves the already-active return location.
- [ ] Use **Sources and mentions** from the selection card, then jump repeatedly.
- [ ] Expected: the selected entity opens directly; jumps preserve the original
      return location rather than replacing it at each stop.
- [ ] Keep an old return control visible while reading past its location.
- [ ] Expected: a preview cannot reveal facts beyond either the visible text
      or the starting point. An older preview cannot borrow information from
      a later return point. Return still restores the original position.

## Placement, Accessibility, And Privacy

- [ ] Check five/six-action new-selection toolbars and six/seven-action saved-
      highlight toolbars, at narrow widths and near every screen edge.
- [ ] Expected: actions fit or wrap into complete rows; the X-Ray card uses the
      same safe-area-aware placement and tablet width cap as definitions.
- [ ] Navigate scope/type chips, list rows, back/order controls, card, facts,
      and mentions with TalkBack/VoiceOver.
- [ ] Expected: meaningful names and roles, selected filters announced, and
      unavailable edition targets reported as disabled.
- [ ] Inspect logs and network requests after selection and card interactions.
- [ ] Expected: no selected text or book contents are logged or sent for X-Ray
      lookup. The index contains no per-user position; filtering stays local.

## Cache And Closed-Sheet Performance

- [ ] Profile a large index while listening with the navigation sheet closed;
      repeat with Contents selected and X-Ray unfocused.
- [ ] Expected: no X-Ray view rebuild or full-index JSON parse per sentence;
      unfocused X-Ray content has no live position subscription.
- [ ] Open X-Ray, change scope/type, then select/drag a name without moving its
      sentence boundary.
- [ ] Expected: the parsed index is shared through RTK Query; `viewXray` is
      memoized by index/boundary rather than re-created for every UI render or
      handle/text change. No selection means no selected-entity view work.
