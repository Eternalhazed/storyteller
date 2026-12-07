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

To sign this device in as someone else on the same server, open Settings and tap
**Switch account** under the server. The browser signs out of its current web
session and asks for the other account's login. Books, downloads, and highlights
stay on the device; the library, reading statuses, positions, and Shortlist
switch to the new account. Books the new account cannot see are removed from the
device.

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
downloads are kept until a read-along has downloaded successfully.

## Home

Home is built from sections, each shown only when it has books. A suggested book
appears in one section at most and carries a short line saying why it's there.
One activity strip at the top shows your open requests and narration syncs for
books you've started or requested. It shows the lead item's status and counts
the items together. Tap it to see the full list or retry a failed sync.

- **Continue reading** or **Continue listening** — a slim strip for the book you
  last had open, in the same format, with progress labeled **N% read**. A
  read-along offers both **Listen** and **Read along**. If you were reading it
  on another device and it isn't downloaded here, tap the download button; it
  opens once the download finishes.
- **Jump back in** — other books you've opened in the last two weeks.
- **Shortlist** — books you've bookmarked to read soon, in your order. It shows
  every bookmarked book, even one already in another row.
- **Next in your series** — for each series you've started, the next book after
  the furthest one you've finished.
- **For you** — recommendations (see
  [Ask and recommendations](../managing/recommendations.md)). **Discover** in
  the Home header opens all your picks and the reading helper. **Ask** is for
  what you want right now; **Preferences** saves your usual tastes.
- **Nearly done** — books more than half read that you haven't opened for two
  weeks.
- **Start a new series** — the first book you own of each series you haven't
  started.
- **To read** — unstarted books that aren't part of a series.
- **Recently added**, then **Magazines**.

Books you started but haven't opened for two months move to **Paused**, a link
at the end of Home, so they don't crowd your other rows. To hide, show or
reorder sections (hold and drag a section), change the cover size, or show a row
for each of your collections, open the Home menu and choose **Customize home**.
Shelves you build in the web app appear as Home sections too.

If Home shows **Review nearly finished titles**, open it to mark books you have
finished. **Collapse** hides the list without dismissing the review.

## Shortlist

Bookmark a book for your Shortlist from its long-press menu, the **Add to
Shortlist** button on its page, or by choosing **Shortlist** in its status
picker. Bookmarked books show a small bookmark on their cover. Open the
Shortlist from its Home row to see it in full and use **Edit order** to
rearrange it.

A book leaves the Shortlist when you start it, or when you finish it if you
change that in **Settings → Shortlist**. The Shortlist belongs to your account,
so it's the same on every device and in the web app.

## Series

Open **Series** from the top of Home to see every series you own. Each one shows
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

## Returning after looking up a passage

Opening a passage from X-Ray, Bookmarks, or Highlights lets you look around
without replacing your saved reading position. Tap **Return** (it shows the page
you came from) in the reader or player to return to the original passage, even
after visiting more than one reference. If you want to save the place you found
instead, open the navigation sheet and tap **Continue here**.

Contents jumps outside a preview still move your saved position and offer a
one-tap undo. During a preview, reading or listening progress stays at the
original location, and X-Ray does not reveal information beyond it. Narration
pauses for a preview and does not restart automatically when you return. If
another device reports a newer position during a preview, it is offered after
you return.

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
highlight swatch, Copy, Define, Wikipedia, and Google Search. When you tap an
existing highlight, the toolbar also shows Delete.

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
