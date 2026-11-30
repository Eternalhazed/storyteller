---
sidebar_position: 4
---

# X-Ray

X-Ray is a spoiler-safe reference for the book you are reading. It keeps track
of characters, places, groups, and important things, with descriptions, key
facts, and the sentences that mention them. In a Storyteller reader that
supports X-Ray, the information grows as you read instead of revealing the whole
book at once.

In the mobile reader, **Just now** recalls entries from the recent passage.
Mentions are grouped by chapter; chapters without titles use their book order
(for example, **Chapter 12**). Tap a mention to open its passage and briefly see
the matched sentence. **Back to where I was** returns to your reading position
without saving progress at the reference.

## Enable X-Ray

A server administrator can configure X-Ray on the web **Settings** page: open
**Processing**, then find the **X-Ray** section.

1. Enter an **Anthropic API key**. This is a separate provider credential, not
   your Storyteller password. Storyteller stores the key encrypted with its
   other provider credentials.
2. Choose a **Model**, or keep the default, `claude-haiku-5-5`.
3. Optionally enable **Generate X-Ray automatically**. It is off by default.
   When enabled, Storyteller queues X-Ray for newly imported ebooks and after
   successful readaloud creation, unless the book already has a current X-Ray.
   When the server starts, it also queues every book that has no X-Ray, or one
   built by older generation rules, except books everyone has marked **Read**;
   those keep the X-Ray they have. That pass runs once per version of the rules,
   so a book that cannot be read is retried after an update, not at every
   restart. Turning the setting on takes effect for existing books at the next
   server start.
4. Save the settings.

You can also provide these settings through
[declarative configuration](../installation/self-hosting.md#declarative-configuration).

:::warning Book text leaves your server

Generating X-Ray sends the book's text to **Anthropic**, using its paid API.
This is different from local audiobook transcription: X-Ray generation is not an
on-device or entirely self-hosted operation. Only enable it for books you are
comfortable sending to that provider.

:::

## Cost

With the default model, measured generation costs are about **US
$0.05 for a
short novel** and **US $0.20–$0.25 for a long novel of 150,000 words
or more**. These are estimates, not fixed prices: book length, the selected
model, and Anthropic's current pricing affect the actual charge. Regenerating a
completed X-Ray uses the API again. Paused or interrupted generation saves
completed passages so a resume or retry does not need to send those passages
again.

## How spoiler safety works

Storyteller generates X-Ray by reading the ebook in order, one passage at a
time, without showing the model later passages. Names, descriptions, facts, and
passage summaries are recorded with the point in the book where they become
known. When you open X-Ray in a supported reader, it filters that information
and the list of matching sentences to your current reading position, so later
revelations stay hidden. X-Ray is shared for the book, but the visibility
boundary comes from each reader's own position; it is not based on another
person's progress. Like other generated text, its descriptions can still contain
mistakes. A passage the model cannot answer may be skipped, so some information
can be missing.

## Generate or regenerate a book

Open a book's processing actions in the web interface. The X-Ray state next to
the action says **No X-Ray yet**, or **X-Ray ready** with its generation date.
Choose **Generate X-Ray** to create one. You need permission to process books,
an available ebook, and a configured Anthropic key. The action works for ebooks
without an audiobook as well as books with synchronized narration.

Generation runs in the **processing queue**, where it is labelled **X-Ray**. The
book page shows when its X-Ray job is queued, running (with progress), or
paused, and refreshes the ready state automatically when the job finishes. One
X-Ray job can run alongside one readaloud-alignment job, so it does not wait for
a long alignment to finish. You can pause, resume, or cancel it from the queue.
An in-flight passage is allowed to finish and save before a pause or
cancellation takes effect.

To refresh an existing X-Ray—for example, after changing the model—wait for any
current X-Ray job to finish, then choose **Regenerate X-Ray**. A confirmation
explains that this sends the book to Anthropic again and costs again. The
existing X-Ray remains available until its replacement is ready. If a job is
paused, resume it from the queue; generating again does not unpause it. If you
have just paused or cancelled a running job, wait for its in-flight passage to
finish before trying again.

If generation fails, check the job's error in the queue, correct the problem,
and request generation again to resume its saved progress. X-Ray generation does
not change the book's readaloud status.
