# @storyteller-platform/xray

Builds an X-Ray file for an EPUB: the characters, places, groups, and things in
the book, what the text has said about each, and every sentence that names them.

The file is spoiler-safe by construction. A language model reads the book one
passage at a time, in reading order, and each thing it records is stamped with
the sentence a reader must reach before seeing it. A reading app passes the
reader's position to `viewXray` and gets back only what is stamped at or before
it.

## How it works

1. The book is split into sentences with the same code that
   `@storyteller-platform/align` uses to mark up a book for narration, so
   sentence `n` of spine item `id` is the element `<span id="{id}-s{n}">` in the
   aligned book.
2. The sentences are cut into passages of about 3,000 words that never cross a
   spine item.
3. For each passage, the model is given the entities known so far and the
   passage with its sentences numbered. It returns new entities, new names for
   known ones, a revised description, and notable facts that each cite a
   sentence.
4. A name must appear literally in the passage. Bare honorifics and
   interjections are not names. For key facts the model selects, rather than
   paraphrases, a complete sentence of up to 240 characters. The words and
   punctuation must match the numbered sentence after collapsing whitespace. The
   final mention index must also identify the entity in that sentence.
5. Duplicate entries of the same type are combined when one name's distinctive
   words fit inside another's. Shared titles are ignored, and another holder of
   a shared word prevents a merge unless all the names nest from shorter to
   fuller. Names in unspaced scripts use substring containment instead. The
   earliest entry survives, with every recorded item kept in sentence order.
6. Mentions are found without the model, by matching every known name against
   every sentence. A capitalised one-word alias is treated as an ordinary word
   only when the book uses its lowercase spelling at least as often as its
   capitalised spelling away from sentence or utterance starts. Such an alias is
   skipped at the start of a sentence or an utterance (an opening quotation
   mark, a dash, or a colon). Mid-sentence uses still count. These usage counts
   are collected once for the book; intentionally lowercase aliases are not
   skipped.

### What is visible when

The words of the book are visible where they stand. Anything the model wrote or
judged with a whole passage in view waits for the end of that passage:

- A mention is visible at its sentence, once the reader knows the name used in
  it belongs to the entity.
- The name an entity first appears under is visible where it appears. A fuller
  or shorter form of a name the reader already has ("Hook", "James Hook") is
  visible where it appears. Any other name waits for the end of the passage that
  tied it to the entity, so a reveal is never shown early.
- Descriptions, facts, and passage summaries wait for the end of their passage.
  A fact points back to the source sentence, not the end of the passage. The
  reader sees the quotation itself and can open it in context. This verifies
  what the book says, not whether a narrator is reliable.
- Older files may contain model-written facts. `viewXray` never presents those
  paraphrases as evidence. It displays the indexed sentence instead, only when
  that sentence names the entity under an alias known by the passage end.
  Missing, unrelated or mistimed citations are omitted. This works offline
  without rewriting the file. Descriptions remain separate model-written
  summaries.

## Usage

```ts
import { createAnthropicModel, generateXray } from "@storyteller-platform/xray"
import { readBookSource } from "@storyteller-platform/xray/epub"

const source = await readBookSource("book.epub")
const { xray } = await generateXray(source, {
  model: "claude-haiku-5-5",
  callModel: createAnthropicModel({ apiKey }),
})
```

`@storyteller-platform/xray/epub` is the only entry point that loads
`@storyteller-platform/align`, with its native and WebAssembly code. The main
entry point runs anywhere, so a server can read the book in a worker thread and
do the rest in its main process.

`readBookSource` must segment the book exactly as `markup` did when the book was
aligned, or sentence numbers will not match the aligned book. Both use the
language declared in the EPUB unless told otherwise, so pass a locale to one
only if you pass the same locale to the other.

Reading apps import from `@storyteller-platform/xray/view`, which has no Node
dependencies:

```ts
import { findEntity, viewXray } from "@storyteller-platform/xray/view"

const known = viewXray(xray, boundary)
const selected = findEntity(known, "Captain Hook")
```

`boundary` is an ordinal: the zero-based number of the last sentence the reader
has reached, counted across the whole book. `ordinalOfFragment` and
`ordinalAtProgression` convert a reading position to one, and `locateSentence`
converts back.

## Command line

```sh
ANTHROPIC_API_KEY=... yarn workspace @storyteller-platform/xray cli \
  generate book.epub --out xray.json --state xray.state.json

yarn workspace @storyteller-platform/xray cli show xray.json --at 0.25
```

`--state` saves progress after every passage, so an interrupted run resumes
without paying to reread what it has finished. A passage the model cannot answer
after several attempts is skipped and reported, so one bad passage does not stop
the book. `show` prints what a reader a quarter of the way through would see.

Generator rule changes invalidate saved generation progress, not completed
files: schema-1 files from generator version 1 remain readable until
regenerated.

## Limits

- Entries with unrelated names are not merged just because later text reveals an
  identity. The model must attach the new name to the known entry.
- A name used at least as often as an ordinary lowercase word can be missed at
  the start of a sentence or speech, even when it really refers to the entity.
- Pronouns and descriptions ("the captain") are not resolved to an entity, so
  mentions are the sentences that use a name.
- The model is told to use only the passage in front of it, and invented names
  are rejected, but a description of a very famous book can still be coloured by
  what the model already knows.

## Tests

```sh
yarn workspace @storyteller-platform/xray test
```
