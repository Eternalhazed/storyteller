# Ask and recommendations

---

Readers can type what they want ("The Gates of Rome and Killer of Men", "the
next Expanse book", "I just finished Post Captain", "something like Sharpe but
at sea") and get real books back, and the app keeps a short list of picks for
each reader that refreshes on its own. Every pick ends in the
[request picker](./book-requests.md): nothing is ever requested without the
reader tapping it.

Recommendations are off until an Anthropic API key is set (Settings →
Processing, the same key X-Ray uses). With no key, every recommendation control
is hidden.

## Setting it up

| Setting                             | Meaning                                                                                                                                                                                                                                                                                              |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Anthropic API key                   | Shared with X-Ray.                                                                                                                                                                                                                                                                                   |
| Recommendation model                | Runs the reading helper and every set of picks: looks books up, checks them against the reader's library and writes the reasons. Default `claude-sonnet-5-5`.                                                                                                                                        |
| Fast recommendation model           | Helps match imported reading history to the catalog. Default `claude-haiku-5-5`.                                                                                                                                                                                                                     |
| Monthly recommendation budget (USD) | Weekly and automatic picks and the reading helper stop for the month once spent. Default 5.                                                                                                                                                                                                          |
| Parallel API key                    | Optional. Lets the reading helper search the web for books readers recommend for what was asked. Searches carry only the reader's own words and the books they named, never their history.                                                                                                           |
| FetchLayer API key                  | Optional. Lets the reading helper read Reddit threads where readers answered a request like the reader's ("series like Sharpe"), in general book communities and the genre, author and series communities that fit the request. Searches carry only the reader's own words and the books they named. |
| OpenRouter API key                  | Optional. Turns on dictation (the microphone) in the reading helper.                                                                                                                                                                                                                                 |
| Speech model                        | The OpenRouter transcription model for dictation. Default `microsoft/mai-transcribe-2`.                                                                                                                                                                                                              |

The keys are stored encrypted. With
[declarative configuration](../installation/self-hosting.md#declarative-configuration)
they can come from `parallelApiKey` and `fetchlayerApiKey`, or from a secret
file with `parallelApiKey_file` and `fetchlayerApiKey_file`; a key set there
cannot be changed in the web UI. Without a key, its search is not offered.

Book data comes from public catalogs (Audible's catalog for audiobooks, series
and similar titles; Open Library for ISBNs and books without an audiobook). No
catalog key is needed. Answers are cached in the database.

A typical full set of picks costs a few US cents. Readers can refresh by hand as
often as they like until the monthly budget is spent; asking and steering always
work, even once it is.

The reading helper's searches count toward the monthly budget. A web search
costs
$0.005. A Reddit search, or reading one thread's top comments, costs one
FetchLayer credit (about $0.002);
a turn makes at most two Reddit searches and reads at most four threads, and
searches and threads are cached for a week.

Reddit's search finds nothing for long queries, so each Reddit search uses at
most four keywords ("Victorian colonial military like Sharpe"). A search that
finds nothing is retried once with the book or series the reader named ("like
Sharpe"), which counts as one of the two searches. Threads whose titles share a
word with the request come first; a thread that shares none is read only when
its title is plainly a request ("similar to", "like", "series recommendations").

Each Reddit search covers the two busiest general book communities plus up to
three that fit the request, from a list of verified reading communities that
ships with Storyteller (`applications/web/src/recommendations/subreddits.json`):
the named author's or series' own community first, then genre communities by
their sub-genre and genre tags, then history and other topic communities whose
members answer reading requests. A topic community is searched only for posts
that mention books, and its threads are read only when the title plainly asks
for books. A thread from a genre, author or series community comes before a
busier general one.

For a genre the list does not cover, the helper looks for communities once per
turn ("solarpunk books"), keeps only those whose description is about books and
that have at least 100 posts and comments a week, and remembers the answer for
30 days. Every listed community's activity is checked again once a month, a few
at a time in the background (one FetchLayer credit each): one that went private,
was banned or vanished is skipped, and a quiet one comes after the busy ones
unless the reader names its author or series.

## What readers see

- **Ask / Reading helper**, for what the reader wants right now, from the ask
  box at the top of **Discover** (the button in the Home header) or Search when
  nothing in the library matches. Each reader has one conversation per device:
  coming back within a day picks it up where it was, and after a day of quiet
  (or **Start over**) it begins fresh. It opens with a few starting points drawn
  from the reader's own history ("Next in Aubrey-Maturin", "More like Master and
  Commander", "Start a new series", "I just finished…"), asks at most a short
  question at a time with tap-to-answer choices, and then acts: it looks up
  named books, finds picks for what the reader described, or finds what to read
  after a finished book. Picks appear in the conversation a few seconds later
  and also stay under Discover (For what you asked, or Because you finished …).
  Every pick is a real catalog book the reader has not read, does not have and
  has not turned down, with its reason and the facts it rests on. It only talks
  about books and never requests anything by itself. Named books come back as
  cards that say what is already true: on your shelf, on your To read, in the
  library (never whose), requested (with its progress), or Get. "The next book"
  of a series is the one after the furthest the reader has read. A title that
  could mean several books asks which one; a title the catalog does not know
  says so instead of guessing. Follow-ups such as "the second one" or "the next
  in that series" work from the books already shown, and every answer ends with
  a few next steps to tap. For a theme, an era or "something like X", the helper
  also reads Reddit threads where enthusiasts answered the same kind of request,
  when a FetchLayer key is set. Books a thread names are checked like any other
  before they can be picks, and a pick can cite the thread ("Recommended in an
  r/HistoricalFiction thread on series like Sharpe").
- **Dictation**: with an OpenRouter key set, the helper shows a microphone. The
  reader records up to a minute; the server converts it and sends it to the
  speech model, and the text lands in the message box to edit or send.
  Recordings are not stored.
- **For you** on Home: six to eight picks, hideable in Customize home. **View
  all** opens Discover.
- **Discover**: picks in three sections, plus "For what you asked" after the
  reader asks the helper and "Because you finished …" after they finish a book.
  Missing from your series (the next unread book of each series the reader
  follows) and From your lists (their to-read and owned books) come straight
  from their history; New to you is chosen by the recommendation model. Each
  pick has a short reason and the facts it rests on. Readers can Get, Save, mark
  it already read, put it off for eight weeks, or turn it down for good. While
  picks are being found, a progress card shows each step.
- **Preferences**: the reader's defaults for future picks — subjects, series or
  standalone, one or more series lengths, and format — plus history and
  notification settings. Subjects list the reader's own first, then common
  genres and moods, and readers can add their own. Series length is a
  preference, never a filter: a strong shorter series still shows, labeled. Use
  **Ask** for a one-off change of mood without changing these defaults.

## When picks refresh

- Every Sunday at 05:00 server time, readers half an hour apart.
- After a reading history import.
- Half an hour after a reader marks a single book Read. Marking several books
  read at once starts nothing.
- When the reader asks, steers or refreshes.
- Every day at 04:00 the server checks the series each reader follows for new
  books, without using the model, and can send a "New book in your series"
  notification (on its own notification channel).

A refresh that fails or is cut short by a restart leaves the previous picks in
place; an interrupted one is retried once.

## Reading history

Each reader can import their own history on the web, under their account menu →
Reading history:

- **Goodreads**: My Books → Import/Export → Export library, then upload the CSV.
- **Audible**: `audible-cli library export -f json` on their own computer, then
  upload the JSON.
- **Kindle**: Amazon's "Request your data" export; only the Kindle reading and
  ownership files are read. Kindle reading time is an estimate, so a book it
  suggests was read is only noted, never hidden.

Export files are never stored. Books that cannot be matched to the catalog can
be matched by hand or ignored. Each source can be deleted on its own; books
marked "Already read" from a pick are kept apart and survive re-imports.

## Privacy

Each reader's history, profile and picks are theirs alone. Every model call is
for one reader and holds only that reader's titles, authors, ratings and
answers, never book text. Web and Reddit searches send only the reader's own
words and the books they named, never their history; Reddit results are public
posts, cached for a week. A reader can turn off "Use my reading history" to base
picks only on their Storyteller library and answers.

## Audit trail

So that a reader's report about the Reading helper or the request picker can be
checked afterwards, the server keeps, for each reader separately:

- **Every Reading helper turn**: the reader's latest message, the reply, the
  limits in force after it, the model, each tool the model called with its input
  and the first 300 characters of the result, each pick it chose that was left
  out and why (a ruled-out subject, a book that can't be a pick, one never
  checked, one with no real fact behind it, or a near miss not needed to reach
  the count), the picks shown with their card labels (a near miss's label says
  which limit it misses: "Standalone", "Ebook only", "3-book series, short of
  the 5 you asked for"), the cost, and the error when the turn failed.
- **Every release search the request picker makes**: each ebook and audiobook
  release with its source and id, title, seeders, file types, flags and why it
  was left out, and the recommended pair with its reasons.

Nothing else from the conversation and no keys or tokens are kept. Entries are
deleted after 30 days. An admin (a user who can change settings) can read one
reader's trail at a time with `GET /api/v2/audit?userId=<id>`, newest first; add
`limit` (1 to 200, default 50) to see more or fewer.
