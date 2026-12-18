# Storyteller Apps

_this page to be updated when the v2 mobile apps are released_

---

## Downloading the application

There are Storyteller Reader apps on the
[iOS App Store](https://apps.apple.com/us/app/storyteller-reader/id6474467720),
and on the
[Google Play Store](https://play.google.com/store/apps/details?id=dev.smoores.Storyteller).
If you have trouble searching for the app, please use the full app name:
Storyteller Reader.

### Obtainium configuration

If you'd like to use Obtainium rather than the Google or Aurora Store for
installing Storyteller, you can import
[this Obtainium config](./storyteller-obtainium-config.json).

## Logging into the application for the first time.

When you first install the Storyteller mobile app, you will need to configure
your server URL in the app settings. This should be set to the URL for your
[web interface](settings.md#library-settings). If you were invited to the
server, it is the base URL in your invite (the URL minus the
/invite/bunch-of-numbers part).

### Switching to a different account

To sign this device in as someone else on the same server, open **Settings →
Accounts & servers** and tap **Switch account** under the server. The browser
signs out of its current web session and asks for the other account's login.
Books, downloads, and highlights stay on the device; the library, reading
statuses, positions, and Shortlist switch to the new account. Books the new
account cannot see are removed from the device.

Avoid **Log out** for this: it removes the server and every book on it that is
not downloaded, along with those books' highlights.

## Downloading books

Once you are
[logged into the server](tutorials/basic-user.md#logging-into-the-web-server-for-the-first-time),
you can download books that can be read offline. When you _are_ online\*, your
position will sync to all other devices that are also online.

\*_Online here refers specifically to being on the same network as the
Storyteller server._

### Downloading books from the server

After you've configured your server URL and signed in, open a book from Home or
search to see the formats you can download. The book card and its details use
the same download states: **Queued**, **Downloading**, **Preparing**,
**Available offline**, and **Failed**. You can cancel while a download is queued
or transferring, but not while the app is preparing the book. Wait for
**Available offline** before going offline. Downloaded books appear on **On this
device**. If a transfer was interrupted by closing the app, choose **Resume
queue** to restart pending transfers. For a failed download, choose **Try
again**.

A book with both an ebook and an audiobook also shows a **Read-along** row with
the server's narration sync status. While syncing, it shows one percentage for
the whole sync and names the current step: **Preparing audio**,
**Transcribing**, or **Matching text to narration**. An approximate time left
appears once the server has enough progress to estimate it. A sync can also be
waiting, paused, or failed. If it fails, use **Try again**.

If a downloaded read-along can't be read on your device, the app reports it to
the server once. The server checks its copy and either fixes it in place,
re-syncs the narration, or confirms the problem is on the device; the app
downloads the fixed read-along again automatically. Your ebook and audiobook
downloads are kept until the downloaded read-along opens successfully. If a book
won't open, you can retry, download a fresh copy from your library or switch to
another format already on this device. Removing a playing format stops playback
and saves your place first.

## Library and Activity on Android

In **Settings → Navigation position**, choose **Bottom**, **Left** or
**Automatic**. Automatic uses the side on wide screens. In a small window the
tabs move to the bottom even if you prefer the left. System buttons remain
available below the tabs. **Library** shows all books available to the current
reader. Switch between covers and a list, search across titles, authors,
narrators, series and tags, or browse authors and collections. Books imported on
this device share matching local author, series and tag entries without merging
them into a server library. On a wide screen, select a book to open its details
beside the list. Close the details or press Back to return to browsing.

Combine **Filters** to narrow the results. For example, choose **Downloaded**,
**Readaloud**, and **Under 10h** for short read-alongs you can use offline.
Downloaded applies to the selected format. A time limit excludes books with no
known duration. **X-Ray on device** uses the local index, not the server's
generation queue. Choose **Shelves → Save as shelf** to reuse a search, filters
and sort order. These shelves update as books change and stay on this device.
You can also browse your server shelves. On narrow screens, **Browse** groups
authors, collections, Shortlist and server shelves.

**Activity** groups work by book. Check **Needs attention** for stalled
downloads, edition choices and failed syncs. Tap **Request history** to see
older requests. Swiping the activity strip hides the requests and syncs it
shows. To hide one request, choose **Hide from Home**. Neither action closes a
request or stops a download. Use **Show on Home** in Activity to restore it.

## Home

Home is built from sections, each shown only when it has books. A suggested book
appears in one section at most and carries a short line saying why it's there.
One activity strip at the top shows your open requests and narration syncs for
books you've started or requested. It shows the lead item's status and counts
the items together. Tap it to see the full list or retry a failed sync.

- **Continue reading** or **Continue listening** — the book currently playing
  takes priority. Otherwise, resume your most recent reading session. A
  read-along offers both **Listen** and **Read along**. If you were reading it
  on another device and it isn't downloaded here, tap the download button; it
  opens once the download finishes.
- **Also reading** — pin a second book here or resume a recent one. Put a book
  aside to take it out of rotation without marking it finished. Find it again in
  **Set aside books** in the Home menu.
- **Shortlist** — books you've bookmarked to read soon, in your order. It shows
  every bookmarked book, even one already in another row.
- **Next in your series** — for each series you've started, the next book after
  the furthest one you've finished.
- **For you** — recommendations (see
  [Ask and recommendations](../managing/recommendations.md)). **Discover** opens
  all your picks and the reading helper. **Ask** is for what you want right now;
  **Preferences** saves your usual tastes.
- **Nearly done** — books more than half read that you haven't opened for two
  weeks.
- **Start a new series** — the first book you own of each series you haven't
  started.
- **To read** — unstarted books that aren't part of a series.
- **Recently added**, then **Magazines**.

Books you started but haven't opened for two months move to **Set aside**, a
link at the end of Home, so they don't crowd your other rows. To hide, show or
reorder sections (hold and drag a section), change the cover size, or show a row
for each of your collections, open the Home menu and choose **Customize home**.
You can also choose which saved Library and server shelves to show on Home.

If Home shows **Review nearly finished titles**, open it to mark books you have
finished. **Collapse** hides the list without dismissing the review.

## Shortlist

Bookmark a book for your Shortlist from its long-press menu, the **Add to
Shortlist** button on its page or its cover menu. Shortlist priority is
independent of reading status. Open the Shortlist from Home or Library to move
books to the top or edit their order.

A book leaves the Shortlist when you start it, or when you finish it if you
change that in **Settings → Home & Shortlist**. The Shortlist belongs to your
account, so it's the same on every device and in the web app.

## Series

Open **Series** to see every series you own. Follow a series, pause its
suggestions or hide them from Home without removing any books. Each one shows
where you stand: **3 ahead** counts the books after the furthest one you've
finished, so earlier books you may have read elsewhere aren't counted. You'll
also see **1 left**, **Caught up**, **Not started**, or **#2 not in library**
when the next number is missing. If the next book is in your library, the series
page puts it and its reading, listening, or download action at the top. The full
series is still listed in order below.

## Finishing a book

Near the end of a book (95% by default), the reader asks **Finished?** You can
mark it read, mark it read and start the next book in its series (or the top of
your Shortlist), or choose **Not yet**. A book you start moves from **To read**
to **Reading** on its own. Change the threshold, switch to marking books read
automatically, or turn this off in **Settings → Finishing books**.

## Reading appearance

Choose **Settings → Reading appearance** for your defaults. Inside a book, open
**Aa** to adjust the page while you read. Tap the handle or drag it up for more
space, or tap the page above the controls to close them.

- **Typography** compares the same sentence in each bundled and imported font.
  Choose a family, then adjust font size and line height.
- **Theme** changes colors for all books.
- **Layout** controls pages or scrolling, margins and alignment. Floating
  toolbars apply to all books.
- **Narration** highlights or underlines the words being read aloud.

Use **Set as defaults** to carry your book’s typography, layout and narration
settings to other books without replacing their individual overrides.

## Contents and maps

In **Contents**, choose **Beginning of book** to preview the opening pages
without moving your saved place. Use **Return** to go back. Choosing a chapter
instead moves you there. If the publisher’s chapter list is missing or sparse,
Android looks for headings and matching printed chapter titles. Sections without
reliable names may appear as numbered sections.

On Android, open **Maps** from Contents or the reader toolbar when maps have
downloaded. Pinch to zoom and drag to pan. **Original** shows the printed map.
**Enhanced** improves the image but can't recover illegible words. Both work
offline. **Create Antique** sends the selected source image for online
processing only after confirmation and may cost credits. Saved editions stay on
the device. Creating another edition is optional, never automatic.

## Returning after looking up a passage

On Android, use **Find in book** in the reader's navigation sheet or select a
phrase to search for it. Search runs on the downloaded text, even without X-Ray
or an internet connection. **What I’ve read** uses your saved place, not a later
page you're previewing. **Current chapter** narrows the search. Choose **Entire
book** only if you're willing to see later passages. Use **Contents** to revisit
recent positions for this book and format.

Opening a passage from search, X-Ray, Bookmarks, or Highlights lets you look
around without replacing your saved reading position. Tap **Return** (it shows
the page you came from) in the reader or player to return to the original
passage, even after visiting more than one reference. If you want to save the
place you found instead, tap **Continue here**, or **Play from here** in a
read-along. On Android, Back closes an open sheet or text selection first, then
returns from a preview before leaving the reader.

Contents jumps outside a preview still move your saved position and offer a
one-tap undo. During a preview, reading or listening progress stays at the
original location, and X-Ray does not reveal information beyond it. Browsing a
reference in the text doesn't seek the narration. If another device reports a
newer position during a preview, it is offered after you return.

## Chapter and book progress

In the reader, tap the progress label to cycle through chapter and book pages,
pages left, and (for read-alongs) time left. Hold the label to pick a display
directly. The book remembers your choice. Page counts are paperback estimates,
not the number of screens on your device. The cover opens book details. Drag the
chapter bar to change your place when the chapter has multiple positions. The
whole-book indicator in the reader is read-only. In the expanded audio player,
choose **Book** to seek across the entire recording. Time left reflects your
playback speed. Books without chapter markers use tracks. For a recording under
an hour, the finish prompt uses your percentage setting rather than assuming the
last ten minutes mean you're done.

## Turning pages during a read-along

Turning or scrolling away from the narrated page while a read-along plays keeps
you where you are; narration carries on without moving the page. **Return**
shows the narrated page and whether it is ahead of or behind you; tap it to go
back. Narration also picks you up again when it reaches the page you are on. To
start narration somewhere else, double-tap a sentence. Screen-reader users can
use the **Play from here** action on **Return** to start from the page shown.

## Magazines on the home screen

Books in a collection named **Magazines** are kept off the home screen's reading
sections, so a batch of issues doesn't push your books out of view. They appear
on their own Magazines row near the end of the home screen, newest first.

## Highlighting and looking up selected text

While reading an ebook, select a word or phrase to show the selection toolbar: a
highlight swatch, Copy, Define, Wikipedia, Google Search and, on Android, Find
in book. When you tap an existing highlight, the toolbar also shows Delete.

Tap the swatch to highlight in your current color. To pick another color, long
press the swatch (or tap an existing highlight's swatch); the color you pick
becomes the one used for your next highlights.

Define shows a short definition from [Wiktionary](https://en.wiktionary.org) in
a card next to the selection, without leaving the book. Tap outside the card to
dismiss it, or tap **Open in Wiktionary** for the full entry. Definitions work
for a word or a short phrase of up to five words.

Google Search uses the full highlighted phrase. Wikipedia searches the phrase in
the Wikipedia app when it can open the search. If the app is unavailable, the
search opens in your default browser.

These lookups require an internet connection. The selected text is sent only to
the provider you choose (Wiktionary for Define) and only after you tap that
action; it is not sent to the Storyteller server for lookup.

## X-Ray

When your server has an X-Ray index for a book, an X-Ray button and navigation
tab appear in the reader. The contents button always opens Contents and the
X-Ray button always opens X-Ray. Browse People, Places, Groups, and Things using
**Just now**, **This chapter**, or **Book so far**. Entity details include known
names, descriptions, key facts, and mention sentences grouped by chapter.

X-Ray is filtered on your device to your reading position, including an estimate
of the visible page, or the sentence being spoken during synchronized readaloud
listening. Select a known name and tap **X-Ray** for a compact card; **All
mentions** opens that entity's detail view. A selection can reveal its own
sentence, but not information from later in the book. Tapping a fact or mention
opens a preview of its passage without changing your saved place.

The index downloads with the book and refreshes when you reopen it. Once cached,
X-Ray works offline and selection lookups do not send text anywhere. Books
without an index keep the existing reader controls. X-Ray is not shown for
standalone audiobook playback, even when that book also has an ebook, because
audio-only timestamps are not aligned to text sentences.
