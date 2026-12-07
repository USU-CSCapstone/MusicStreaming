# Search Design

## Overview
How a search finds and ranks what it finds: names, as built, and lyrics, as decided here. It builds on [`requirements/search.md`](../requirements/search.md) and the shared core ([`general.md` §3](general.md#3-shared-core)); where it conflicts with [`requirements/`](../requirements/), the requirements win.

**The one idea: one search, in the core, over indexes the server and a device build alike, so a device holding what the server holds finds exactly what it finds** ([`requirements/search.md` §2.1](../requirements/search.md#21-one-search-two-places-to-run-it)). Nothing about matching or ranking is the server's own: the server reads rows into the core's index, asks it, and turns IDs back into rows.

---

## 1. Names

Built, and described where it is built: matching and ranking in `crates/core/src/search.rs`, which says its rules in full; the server's indexes and their freshness in `crates/server/src/api/search/indexes.rs` and [`database.md` §4](database.md#4-pagination).

- **A library's names are one index in memory**, rebuilt in the background when its names version moves, which only what search indexes moves: names, and a tag's track count. A user's playlists are a small index built for each search and searched with the library's as one (`Union`), so no one else's is ever in it.
- **A section is a kind, and for tags a type of tag.** Sections order by their best match, ties to the more specific kind; within one, by how well each matched, then weight (a tag's tracks), then folded name, then ID.
- **Paging continues after a match's rank**, its place written out in values, so a rebuilt index neither repeats nor skips. A sorted section leads with its matches when few and walks its list's index when many.
- **Narrowing** by tag or container, and leaving out what the caller hid, is a set of IDs each kind's matches are checked against, kept until the library's change feed moves.
- **Near misses** match again more loosely when nothing matched: a wrong first letter, a typo more, one word left unmatched.

---

## 2. Lyrics

**A lyric match is a track, found by one of its lines that holds every word of the query, shown with that line** ([`requirements/search.md` §1](../requirements/search.md#1-what-is-searched), [§4](../requirements/search.md#4-results)). This section answers Stage 8's open question 3, with the decisions §3 records; the core matches and ranks (`crates/core/src/search/lyric_query.rs`), and the server's `lyrics` section shows the matches (`crates/server/src/api/search/lyrics.rs`).

### 2.1 What is indexed

- **A line is the unit.** Synced lyrics are already lines (`SyncedLine`); plain lyrics are split at line breaks. Blank lines, and section labels that are a line of their own in brackets (`[Chorus]`), are not lines. A line is folded into words exactly as a name is (`words`), so `aint` finds `Ain't` in a lyric as in a title.
- **Each distinct line of a track once.** A chorus sung four times is one line, kept where it first comes, since a track is one result however often its words recur. Lyrics repeat a great deal, so this is most of what keeps the index small (§2.5).
- **Only tracks that have lyrics**, which is most tracks' absence costing nothing. What the caller hid, and what a tag filter or `within` leaves out, are left out as a names search leaves them out, by the same sets.

### 2.2 Matching

- **Every word of the query matches a word of one line**, in any order, as a name's words must: exactly, as a prefix (the query's last word, as it is being typed), or with the typos a word of its length allows, first letter right. An earlier word's typos count to the whole word, so `dream` matches *dreams* with one. A leading article in a query of more than one word may go unmatched, as for names.
- **A query of fewer than three characters searches no lyrics**, its words' characters counted: a first letter or two are in about half of a large library's lines, which costs the most to rank (§2.3) and says the least, so the section is left out until a third is typed.
- **One line, not a span of lines.** A remembered phrase that crosses a line break is the case this misses; matching across two adjacent lines would catch it at the cost of more candidates to check for every query and a larger index. One line, and the second only if it is missed in use.

### 2.3 Ranking

- **Within the section, a track by its best line**, lines ranked in two steps, since the index knows which words a line has but not their order (§2.5):
  1. **Every line that matches, by what the index knows**: fewer typos, the query's leading article matched, fewer words matched only as a prefix, fewer words in the line beyond those matched (a shorter line is the likelier one meant), then the track's ID and the line's place.
  2. **The best 200 tracks of those, their lyrics read back from where they are stored, with the tracks that have a line holding the query's words in order and together first** (the phrase remembered), each by its best such line, which may not be the one step 1 chose, ranked as step 1 ranks lines; the rest keep their order after them. A leading article that may go unmatched is not part of the phrase. A query of one word, which every matching line holds in order, reads nothing back.

  The server keeps the last few searches' step 1 matches, everything they found, while the index they were matched in stands, and narrows them to what each caller's search keeps: a page after the first, the Lyrics tab, or the same words again match no line again. Step 2 runs for each, on what the caller keeps.

  A device does the same over its own stored lyrics, so the two rank alike. A phrase only past the first 200 tracks is not lifted; in practice the lines that hold a phrase are among the shortest and least mistyped, so step 1 already keeps them near the top. At the heavy case, step 1 takes 2 ms for a rare word, most of it finding the words it matches with a typo, and 18–35 ms on an M5 for the commonest words and first letters, which hold up to half the lines; step 2 takes 4 ms more, given the lyrics read.
- **Among the sections, a lyric section never outranks a name matched exactly** ([`requirements/search.md` §4](../requirements/search.md#4-results)): it sorts as if its best match were never exact, so a section whose best is an exact name comes first, and against inexact names it is compared as they are. So searching a title shows the song's name before its chorus, and searching a line no title holds puts lyrics first.
- **A lyric can be the top result**, when its section leads: typing a half-remembered line puts that song at the top, ready to play, with the line shown. Otherwise the top result is a name, as now.

### 2.4 What a match shows

- **The line, one line before it and one after**, as `LyricMatch` names them, read from the stored lyrics for the matches shown, not kept in the index. A synced line carries its `startMs`, a plain one none.
- **Playing a match plays the song from its start**, as any song plays from a list; the line is shown, not played from. Starting at `startMs` would need the queue to start partway through a track, which it does not, or a seek once it has started.
- **Lyrics change on their own**: a plugin adds them, a scan finds an `.lrc`. They get **a version of their own**, which triggers on `track_lyrics` move, so a lyric written rebuilds only the lyric index and a renamed track only the names one.
- **A search never waits for a library's first lyric index**, which at the heavy case reads every lyric back and takes seconds, far longer on a Pi. The server builds every library's indexes as it starts, names first; until a library's lyric index is ready, a search of every section answers with its names and no lyrics section, and starts that build if nothing has. The lyrics section, which has nothing else to show, waits for it.

### 2.5 Memory, on the server

**An index in memory, as names are, with compact postings, under 100 MB for the heavy case: 89 MB, measured, which is close.** The heavy case is 150,000 tracks with lyrics, each 30 lines of its own and a chorus of five sung three times, so 45 lines and 35 distinct, of 4 to 10 words drawn from a 300,000-word list as a language's words occur (`benchmark_lyrics_full_scale`). Its words are 3 to 12 letters, so they seldom collide, and the lines use 280,000 distinct words of them, as real lyrics over so many tracks, in several languages and full of names, slang and spellings, have a few hundred thousand. Its 5.25 million distinct lines build in 4 s on an M5, a track at a time, so building holds the index and its postings' spare room, however many lyrics are read: the server reads them a batch at a time. At its peak, counted by the allocator, that is 259 MB, of which each distinct word's growing postings and its spelling, kept until the words are sorted, are much of the rest; with a 60,000-word list it is 170 MB.

| What | Measured |
|---|---|
| Postings: each word's lines, as variable-length gaps | 68.2 MB |
| Each line's place among its track's lines | 10.5 MB |
| Each line's count of words | 5.2 MB |
| Vocabulary, its words end to end | 3.3 MB |
| Each track's ID and where its lines end | 1.8 MB |

- **The postings grow with the vocabulary**, since a rarer word's lines lie further apart and their gaps take more bytes: a list twice as long, used to 545,000 distinct words, measured 96 MB, the postings 72 MB of it. A larger library than the heavy case, or one with far more distinct words, may pass 100 MB, and then its postings would have to move to the database (below).
- **The vocabulary is kept end to end**, one string and where each word ends, as the names index keeps its own. Each word in a `String` of its own would take 8.9 MB, before the allocator's rounding of each, which this saves too.
- **Each line's words, in order, are not kept**: with where each line starts, they measured 79 MB with a smaller vocabulary, and would have put the index near twice its size. Order is needed only to lift the lines that hold the query as a phrase, which reading the best 200 lines back does (§2.3).
- A typical library has lyrics for far fewer tracks, and the index costs nothing for a track with none.
- **Building's peak is set by finishing.** The words are sorted only once every track is added, and the index's postings, their ends, its vocabulary and the words' ends are then written out of the builder's per-word lists. Each of the four is first reserved at its final length (the summed lengths of the words' postings, the number of words, the summed lengths of the words), so none grows by doubling while those lists are still held.
- **A track's lyrics become its lines in one place**, the core's `Stored`: timed lines when there are any, each with when it starts, else plain lyrics split at their line breaks. The server makes it from `track_lyrics`' columns, for the index and for the lines a match shows; a device makes it from the API's `Lyrics` JSON (`Stored::from_json`), which gives the same lines, so their places agree.
- **Over 100 MB**, the same core matching would read its postings from the database instead of memory, keeping only the vocabulary resident. Searching lyrics with SQLite's own full-text search is ruled out either way: its words and ranking are not the core's, so the device, which has no such engine, could never find what the server finds.

### 2.6 On a device

- **A device indexes the lyrics of the tracks it has downloaded** ([`requirements/offline.md` §1](../requirements/offline.md#1-the-catalog-is-always-there)), with the same core, so with everything downloaded it holds every lyric and finds exactly what the server finds. Its lyric index, in the lyric worker's memory, counts against the downloads, not the catalog; the catalog's small index of the tracks that have lyrics (below) is the catalog's ([`requirements/performance.md` §6](../requirements/performance.md#6-client-footprint)).
- **A device builds its index with `LyricSearch`** (`crates/core-wasm/src/lyrics.rs`), the core's lyric index behind the core's WebAssembly build rather than the catalog's, so a build that outgrows memory takes down nothing else. It is given each downloaded track's lyrics as the API's `Lyrics` JSON, a track at a time, and turns them into lines through `Stored` as the server does; finished, it answers step 1 of a search as one window of the matches the search keeps (the core's `window`): from the start, the first 200 and a page more, while step 2's lift can reach the page asked for, else that page's own. The tracks a search leaves out cross as sorted arrays of IDs.
- **WebAssembly memory is never given back while its instance lives**, so a device holds the build's peak, not the index's size, until it ends the instance. Measured in Chromium with the heavy case's shape of lyrics, added a hundred tracks at a time: 29 MB at 10,000 tracks, 89 MB at 50,000 and 217 MB at 150,000 after finishing (385 MB at 150,000 without the exact reserves of §2.5), and 1.3 MB before anything is added. Finishing 150,000 takes 0.17 s, 0.9 s at a quarter of one CPU, in one call; adding a hundred tracks takes up to 41 ms, 120–141 ms at a quarter of one CPU. A bench gate fails at 250 MB.
- **A device answers a lyric search in steps, with the server's code for all but step 1.** The catalog's `lyricPlan` (`crates/catalog/src/query.rs`) reads the search's parameters as the server does, refuses what it refuses (a cursor of another section among them), and says whether the search reaches lyrics at all, whether the query can be a phrase, the tracks it keeps as the names it shows are kept (the hidden ones, and those under its tag filter and within its container, each sorted), the place its cursor names and how many to show. The lyric index answers with its window; the device opens the lyrics of the window's tracks alone (`lyricsByIds`, their sealed bodies in one read), and the catalog's `lyricAnswer` lifts phrases with them when the window starts at the first match and builds the answer `search` or `searchSection` gives. A match is shown, a search's lyrics section is assembled and a section's page and cursor are cut by the same functions in `crates/catalog/src/search.rs` that the server's handlers call, the server passing the lyrics its SQL read and a device the ones it opened; a track whose lyrics were not opened is not lifted and its match is left out, as the server leaves out one gone since its index was built. The parity test holds a device with every lyric to the server's handlers' answers, top result and order of sections included, and a device's sync gives the same answers. A search that searches no lyrics is one call. One that does is answered in steps only with the library's lyric index ready; the catalog worker reads the file between the steps only after checking that it is still the library's, unchanged by an apply, and that the index is the one it asked, and otherwise starts the search again from the top; a names index let go of meanwhile is built again before the answer, with the window kept. With the index building, failed or absent, it is one call that says so (below). A device asked in place of a server that is only slow is asked the search as it is and told so: it starts no lyric index and moves no index's idle time, answers in steps where the index is ready, and otherwise answers *not searched* (below).
- **It says what it did not search** ([`requirements/search.md` §2.2](../requirements/search.md#22-saying-what-was-searched)): `SearchResponse` and `SearchSectionPage` carry an optional `lyricCoverage` that only a device's answer sets, the server never. The plan keeps what it read of the tracks the search keeps, and a search that searches lyrics is answered from the plan, which reads none of it again, in one of three states that the catalog's `answer_lyrics` takes: *searched* (`lyricAnswer`), with the window and the opened lyrics, where the field is `partial` when some track the search keeps has lyrics the device does not hold, and absent otherwise (a device with no lyric index answers so with an empty window); *indexing* (`lyricUnsearched`), the names alone with `indexing`; and *not searched* (`lyricUnsearched`: the build failed, no key is kept, or the device answers for a slow server with no index ready), the names alone with `partial` when any track the search keeps has lyrics, and absent when none has. A search that searches no lyrics (types without lyrics, another section, a query under three characters) carries no field in any state, and its plan is answered as `query` answers it.
- **What is missing is a yes or no, read over what the search keeps.** It is whether any track the search keeps (not hidden, inside the tag filter and the container) has `lyrics_kind` other than `none` and its lyrics not held, held lyrics being those of a sidecar row whose `extras_rev` is set, and none being held without a sidecar. So a hidden track with lyrics not held, and a search within a fully downloaded album, say nothing was missed. One statement serves every search: it reads the catalog's partial index of the tracks that have lyrics (`tracks_with_lyrics`, `(library_id, id)`), probes each one's sidecar row by its key, and stops at the first the search keeps; a library with no lyrics reads an empty range. When it finds no track of the library missing its lyrics, the device keeps that beside the connection under its `total_changes()`, and every search after it says nothing was missed without reading anything, until a write through the connection (a sync, a hide, lyrics stored or forgotten) or an attach or detach of the sidecar. Otherwise it keeps the last search's answer the same way, for the tracks that search keeps, so the keystrokes of one search within an album, a playlist or a tag filter read once; where every track of a large tag is held and the rest of the library is not, that first read is about 200 ms more than the next. At 500,000 tracks, every one with lyrics held, the first search after a write takes about 165 ms more than the next in Chromium unthrottled, and the next takes what the names search does (the scale bench's `coverage` phase fails over 200 ms); the index costs about 16 MB of the catalog file then, and a page when no track has lyrics.

---

## 3. Decisions

Made for lyrics, before they are built:

1. **The server's lyric index is in memory**, with compact postings, as names are, under **100 MB** for 150,000 tracks with lyrics. Over budget at full scale, its postings move to the database (§2.5).
2. **A match is one line**; not across a line break (§2.2).
3. **A lyric can be the top result** when its section leads (§2.3).
4. **One line of context** before and after the match (§2.4).
5. **A match plays from the start** of its song (§2.4).
