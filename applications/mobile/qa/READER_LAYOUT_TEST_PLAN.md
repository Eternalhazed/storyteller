# Scroll Layout PR Test Plan

Manual QA checklist for the scroll-layout reader changes, especially same-resource navigation, scroll-end locator updates, and active bookmark detection.

## Scope

- iOS and Android EPUB reader behavior in scroll mode.
- Regression coverage for paginated mode where the same native reader code paths are shared.
- Reader position updates, bookmark/highlight/TOC navigation, active bookmark state, and readaloud follow behavior.

## Merge Criteria

- Manual scrolling in scroll mode does not auto-center or snap after the scroll ends when audio is not playing.
- Explicit same-chapter navigation from bookmarks, highlights, and TOC anchors scrolls to the requested target.
- Cross-chapter navigation still changes resources and lands at the requested target.
- The bookmark toolbar action only treats bookmarks visible in the current viewport as active.
- Readaloud playback still follows/highlights the current fragment in scroll mode.
- In scroll layout, side taps only move to the previous/next chapter at the beginning/end of the current chapter.
- Paginated layout behavior is not regressed.

## Setup

- Use at least one EPUB with long chapters and multiple anchors/fragments.
- Add at least three bookmarks in the same chapter: one near the top, one near the middle, and one near the bottom.
- Add at least one highlight in the same chapter.
- Use a book with TOC entries that point into the same chapter if available.
- Test with audio paused/not playing first. Then repeat the relevant readaloud cases while audio is playing.

## Android book maps

- Download a book with server-generated maps. **Open maps** should appear next
  to Contents once all images arrive, even if the reader is already open.
  Check a small phone with X-Ray and narration enabled, then rotate the tablet.
- Download a book before its server maps are ready. Reopen it online after
  processing. Confirm the server's unlabeled maps appear in book order as
  "Map" unless captioned. Books without maps and books imported only on the
  device must not show **Open maps**.
- After the maps download, reopen the book in airplane mode. On a
  low-resolution map, compare the enhanced view with
  the original. Zoom, pan and fit the image. For a map without an enhanced
  image, check that **Enhanced** is hidden. Check that changing editions
  never starts label recognition or shows a search field.
- Select **Create Antique**. Cancel before generation: nothing is sent. With
  an approved test account and synthetic map, compare labels and coastlines
  across all three editions, then reopen offline. Replace the enhanced source:
  creating a new Antique must require confirmation and preserve the old one.
  Leave and return during generation: no duplicate submission or lost choice.
- On a disposable server, check that a normal sweep preserves a custom map.
  For an explicit ink restoration set `restoreOriginalInk: true` on one entry
  in its `maps.json`. Check that the old enhanced JPEG survives as a `.bak`,
  the new image retains the printed labels and the flag clears only on success.
- Close with Back. Text position, bookmark state and narration must be unchanged.
  Switch readers or editions and confirm no other book's labels appear.

## Critical Tests

### Manual Scroll Does Not Auto-Center

- [ ] Enable scroll layout.
- [ ] Ensure audio is not playing.
- [ ] Manually scroll within a long chapter and lift your finger.
- [ ] Wait 1-2 seconds.
- [ ] Expected: the reader remains where the user left it. It should not snap, center, or perform a second automatic scroll.

### Same-Chapter Bookmark Navigation

- [ ] Enable scroll layout.
- [ ] Ensure audio is not playing.
- [ ] Open the bookmarks list.
- [ ] Tap a bookmark in the current chapter that is far above or below the current viewport.
- [ ] Expected: the reader scrolls to that bookmark once and then stays put.
- [ ] Expected: the saved reader position updates to the selected bookmark location.

### Same-Chapter Highlight Navigation

- [ ] Enable scroll layout.
- [ ] Ensure audio is not playing.
- [ ] Open the highlights list.
- [ ] Tap a highlight in the current chapter that is far above or below the current viewport.
- [ ] Expected: the reader scrolls to that highlight once and then stays put.
- [ ] Expected: the saved reader position updates to the selected highlight location.

### Missing Contents and front matter

- [ ] Try missing, empty, Start-only and fully authored Contents. Confirm that
      the complete list stays intact; check recovered headings, numbered
      sections and anchors against the actual downloaded text.
- [ ] From the middle of a book, open **Beginning of book**, turn pages and
      return. Repeat while paused, playing and with plain text. Close the book
      during preview and reopen it. Only **Continue here** or **Play from here**
      should adopt the preview position; playing narration must not rewind.
- [ ] Open **Maps** from Contents, compare the count with the toolbar viewer,
      and close without changing text position or narration.

### Same-Chapter TOC Navigation

- [ ] Enable scroll layout.
- [ ] Ensure audio is not playing.
- [ ] Open the table of contents.
- [ ] Tap a TOC entry that resolves to an anchor in the current chapter.
- [ ] Expected: the reader scrolls to that anchor once and then stays put.
- [ ] Expected: the saved reader position updates to the selected TOC location.

### Cross-Chapter Navigation

- [ ] Enable scroll layout.
- [ ] Ensure audio is not playing.
- [ ] Tap a bookmark, highlight, or TOC item in a different chapter.
- [ ] Expected: the reader changes chapter/resource and lands at the requested target.
- [ ] Expected: no extra snap or second automatic scroll happens after landing.

### Scroll Layout Side Taps Within Chapter

- [ ] Enable scroll layout.
- [ ] Ensure audio is not playing.
- [ ] Scroll to the middle of a chapter.
- [ ] Tap the left side of the reader.
- [ ] Expected: the reader does not move to the previous chapter.
- [ ] Expected on Android: the reader UI toggles the same way a middle tap does.
- [ ] Tap the right side of the reader.
- [ ] Expected: the reader does not move to the next chapter.
- [ ] Expected on Android: the reader UI toggles the same way a middle tap does.

### Scroll Layout Side Taps At Chapter Start

- [ ] Enable scroll layout.
- [ ] Ensure audio is not playing.
- [ ] Navigate to the beginning of a chapter that has a previous chapter.
- [ ] Tap the left side of the reader.
- [ ] Expected: the reader moves to the previous chapter.
- [ ] Expected: the previous chapter lands at a sensible boundary position and remains in scroll layout.
- [ ] Return to the beginning of the original chapter.
- [ ] Tap the right side of the reader.
- [ ] Expected: the reader does not move to the next chapter unless the whole chapter fits in the viewport and is also at its end.

### Scroll Layout Side Taps At Chapter End

- [ ] Enable scroll layout.
- [ ] Ensure audio is not playing.
- [ ] Navigate to the end of a chapter that has a next chapter.
- [ ] Tap the right side of the reader.
- [ ] Expected: the reader moves to the next chapter.
- [ ] Expected: the next chapter lands at a sensible boundary position and remains in scroll layout.
- [ ] Return to the end of the original chapter.
- [ ] Tap the left side of the reader.
- [ ] Expected: the reader does not move to the previous chapter unless the whole chapter fits in the viewport and is also at its beginning.

### Scroll Layout Short Chapter Side Taps

- [ ] Enable scroll layout.
- [ ] Navigate to a short chapter where the full chapter fits in the viewport.
- [ ] Tap the left side of the reader.
- [ ] Expected: the reader moves to the previous chapter if one exists.
- [ ] Return to the short chapter.
- [ ] Tap the right side of the reader.
- [ ] Expected: the reader moves to the next chapter if one exists.

### Active Bookmark Detection

- [ ] Enable scroll layout.
- [ ] Add multiple bookmarks in the same chapter.
- [ ] Scroll so only one bookmarked location is visible.
- [ ] Expected: the bookmark toolbar item shows only that visible bookmark as active.
- [ ] Tap the bookmark toolbar item.
- [ ] Expected: only the visible active bookmark is deleted.
- [ ] Expected: bookmarks elsewhere in the same chapter are not deleted.

### Multiple Visible Bookmarks

- [ ] Enable scroll layout.
- [ ] Create two bookmarks close enough that both are genuinely visible in the viewport.
- [ ] Tap the bookmark toolbar item.
- [ ] Expected: verify whether the current product behavior is acceptable.
- [ ] Note: the toolbar currently receives a list of active bookmarks, so if two bookmarked anchors are actually visible, deleting both may still be expected by the current implementation. If that is not desired, fix `BookmarkItem` semantics separately.

### Continue and play here

- [ ] Resume a read-along from Continue. Scroll away from narration while it is
      playing, then double-tap a different narrated sentence. Repeat across a
      chapter boundary and with narration paused.
- [ ] Expected: audio starts at the tapped sentence, highlighting follows, and
      reopening the book restores the new position. No cache reset is needed.
- [ ] Select narrated text and use Play from here. Check that trying an
      unnarrated passage does not replace the last good position.

### Progress display

- [ ] Tap the title or progress line in the reader footer to cycle through
      all displays and wrap. Hold to choose directly. Check that the menu marks the
      selected display and the book remembers it after reopening.
- [ ] Expected: pages left excludes the current estimated page, never falls
      below zero, and does not replace the book percentage. Read-alongs also
      offer chapter and book time left. Check playback speed changes the time.
- [ ] The cover still opens book details; changing metrics does not seek.

### Readaloud Follow Behavior

- [ ] Enable scroll layout.
- [ ] Start readaloud playback.
- [ ] Let playback advance across several fragments.
- [ ] Expected: the active readaloud highlight follows playback.
- [ ] Expected: the reader may auto-scroll to keep the playing fragment visible/centered.
- [ ] Pause playback.
- [ ] Manually scroll.
- [ ] Expected: auto-centering stops while paused/not playing.

## Regression Tests

### Paginated Layout Bookmark Navigation

- [ ] Switch to paginated layout.
- [ ] Tap same-chapter and cross-chapter bookmarks.
- [ ] Expected: navigation works as it did before the scroll-layout changes.

### Paginated Layout Side Taps

- [ ] Switch to paginated layout.
- [ ] Tap the left side of the reader.
- [ ] Expected: the reader moves backward by page/chapter according to existing paginated behavior.
- [ ] Tap the right side of the reader.
- [ ] Expected: the reader moves forward by page/chapter according to existing paginated behavior.
- [ ] Expected: paginated side taps are not restricted to chapter boundaries.

### Paginated Layout Active Bookmark State

- [ ] Switch to paginated layout.
- [ ] Add multiple bookmarks in the same chapter on different pages.
- [ ] Navigate page by page.
- [ ] Expected: only bookmarks on the current page are active.
- [ ] Expected: deleting an active bookmark does not delete bookmarks on other pages.

### Layout Switching

- [ ] Start in paginated layout at a saved position.
- [ ] Switch to scroll layout.
- [ ] Expected: the reader lands near the saved position.
- [ ] Scroll manually and wait.
- [ ] Expected: no unexpected auto-centering while not playing.
- [ ] Switch back to paginated layout.
- [ ] Expected: the reader remains usable and navigates to a sensible position/page.

### Reopen Book

- [ ] In scroll layout, manually scroll to a new position.
- [ ] Leave the reader and reopen the same book.
- [ ] Expected: the reader restores to the saved position.
- [ ] Expected: after restore, it does not keep auto-scrolling while not playing.

### Selection And Highlight Creation

- [ ] Enable scroll layout.
- [ ] Select text and create a highlight.
- [ ] Navigate away, then tap the new highlight from the highlights list.
- [ ] Expected: the reader scrolls to the highlight.
- [ ] Expected: selection/highlight UI still appears in the correct place.

### Chapter Boundaries

- [ ] Test bookmarks/highlights near the very top of a chapter.
- [ ] Test bookmarks/highlights near the very bottom of a chapter.
- [ ] Expected: scroll targets clamp naturally and do not overscroll or bounce into a bad resting position.
- [ ] In scroll layout, verify side taps at the top and bottom boundary follow the dedicated side-tap cases above.

### Aa: Reading appearance

- [ ] Open Aa on portrait and landscape tablets and a small phone, including
      enlarged system text. Expect one third of the screen by default in both
      orientations. Pull the grip both ways to each limit;
      shrinking must not dismiss and expanding must leave at least half the
      book visible. Rotate and switch tabs without losing the chosen size.
- [ ] Scroll to the last action and drag a slider without resizing. Check
      presets, spacing, font previews and custom colors. Tap the handle or page
      to close; reopen at one third. Check screen-reader increment and
      decrement actions and that Contents and footnote heights haven't changed.
- [ ] Play into the bottom lines, open and enlarge Aa, then close. The cue
      should clear the panel where it fits, without a seek or repagination.
      Check paused retention, page turns, scrolling and a detached preview.
- [ ] Choose Day, Sepia, Crisp White, Night and a custom theme from Manage
      themes. Compare each Aa sample with the actual page colors. Verify that
      the active theme has a check mark and is announced as selected.
- [ ] Choose a custom light theme, then a dark theme. Turn on Follow device
      theme and switch the device between light and dark. Both choices should
      be remembered. Tap a preview to stop following the device. Reopen Aa and
      another book: theme changes are for all books.
- [ ] Set different typography defaults in Settings. In book A, change Font
      family, Font size and Line height. Choose Layout, change alignment,
      both margins and Page/Scroll; choose Narration, try Underline and then
      Highlight. Dismiss an unsaved color change, then save a new color.
      Check actual text and narrated passages. Reopen A and then book B:
      only A should have changed. Floating toolbars applies to both.
- [ ] In A, use Reset typography. Font, size, line height and alignment should
      return to the current defaults without changing margins or narration.
      Change the font again and tap Set as defaults. Verify that B without
      overrides picks up the new defaults immediately and that an existing
      book-specific font in another book is unchanged.
- [ ] With a screen reader, check theme selection, tabs, handle,
      the color picker and the labels and values for the sliders and switches.

### Narrated reading appearance

- [ ] In portrait, play short dialogue and a long sentence spanning a page.
      Choose Read-along, then Sea glass. Check the cue follows the exact text,
      not a whole line. Test pausing on both sides of a page turn, seeking and
      playing at increased speed. Repeat a chapter that reuses sentence IDs.
- [ ] Combine Gentle focus with Soft highlight, Underline and None. Check
      contrast on white, sepia and dark paper. Pause with retention on and off.
      Verify a permanent highlight, link and selection still work and that
      a preview, Return and rotation do not move playback.
- [ ] While playing, change paragraph style, word and letter spacing, margins,
      hyphenation, columns and orientation. Check scrolling and narrow windows
      use a single column. Check large system text and all controls on a phone.
- [ ] Save My preset, change appearance, restore the preset and reopen offline.
      Check theme and speed did not change. Reset just line height, change the
      global font and verify only explicit local overrides remain. Close the
      sheet immediately after a slider drag and verify the last value persisted.

### Font And Theme Changes

- [ ] Enable scroll layout.
- [ ] Change font size, line height, alignment, font family, and color theme.
- [ ] With the device offline, use Aa → Typography → Font family to try
      all 15 bundled families and an imported font. Check that the same
      sentence appears in each typeface here and in Settings. Compare the
      actual page, not just the selection label. Check
      bold and italic text, then reopen the book and verify the choice sticks.
- [ ] Expected: the reader remains in scroll layout.
- [ ] Expected: bookmark/highlight/TOC navigation still scrolls to the requested location after reflow.
- [ ] Expected: no unexpected auto-centering while not playing.

### Orientation Or Size Class Changes

- [ ] In Settings → Navigation position, choose Automatic. Check the existing phone
      bottom bar and tablet left rail in portrait and landscape.
- [ ] Choose Bottom with three-button navigation. Press each tab: no animation
      extends behind the system keys and the system buttons remain usable.
      Confirm the bar stays at the bottom after
      rotation. Choose Left in a medium or wide window and confirm the rail is
      pinned on the left. Narrow or shorten the window: the bottom bar should
      replace the rail. Restore the window and verify the rail returns.
- [ ] Restart the app and switch accounts, then switch back. Check the saved
      choice and placement, including when a temporary bottom bar was visible.
      With each placement, tap the mini-player, swipe it horizontally, and
      check that navigating tabs never triggers a player gesture.

- [ ] Check the Activity tab on both the tablet rail and phone bottom bar with
      zero, one, multiple, and more than 99 books needing attention. The count
      sits beside the icon; zero is hidden and 99+ still announces the exact
      number to a screen reader. Verify the mini-player swipes horizontally
      without selecting a tab, and the reader and its sheets have no browse bar.

- [ ] Enable scroll layout.
- [ ] Rotate the device or test a different iPad split size if available.
- [ ] Manually scroll, then tap same-chapter and cross-chapter bookmarks.
- [ ] Expected: viewport-based active bookmark detection remains correct.
- [ ] Expected: no unexpected auto-centering while not playing.

### Rapid Navigation

- [ ] Enable scroll layout.
- [ ] Quickly tap several bookmarks/highlights/TOC items in sequence.
- [ ] Expected: the final tapped item wins.
- [ ] Expected: the reader does not get stuck in a repeated scroll loop.

## Android Parity Checks

Run the same critical tests on Android before merging if Android is in scope for the PR. Pay special attention to:

- [ ] Same-chapter bookmark/highlight/TOC navigation in scroll layout.
- [ ] Manual scroll end not auto-centering while not playing.
- [ ] Active bookmark detection with multiple bookmarks in the same chapter.
- [ ] Left/right side taps in scroll layout only navigate at chapter boundaries.
- [ ] Android side taps in scroll layout still toggle reader UI when they do not navigate.
- [ ] Readaloud follow behavior while playing.
- [ ] Paginated layout regression behavior.

## Known Risk Areas

- Same-resource navigation and normal scroll-position persistence both update the `locator` prop. If unexpected auto-scroll returns, verify that native code can distinguish explicit bookmark/highlight/TOC navigation from a prop echo of a native `onLocatorChange`.
- Anchor-only locators and progression-only locators use different fallback paths. Test both if possible.
- Zero-height or empty anchor elements may rely on progression fallback rather than element-rect visibility.
- Multiple active bookmarks in a single viewport may still be deleted together by design unless `BookmarkItem` is changed.
- Scroll boundary detection uses the active document scroll position. Re-test after typography, theme, and orientation changes because reflow changes the effective top/end thresholds.
