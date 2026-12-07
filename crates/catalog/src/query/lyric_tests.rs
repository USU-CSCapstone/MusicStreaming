//! A device's lyric search in steps: [`lyric_plan`], the core's window over a lyric index built
//! here, and [`answer_lyrics`], paged and narrowed as the server pages and narrows.

use jewelcase_core::{LyricIndex, window};
use serde_json::{Value, json};

use super::*;
use crate::create_schema;

/// How many tracks the library holds.
const TRACKS: i64 = 300;

/// A device database of one library of [`TRACKS`] tracks, "Song 1" on, the odd ones on album 1 and
/// the even ones on album 2, every third carrying the tag 7.
fn device() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    create_schema(&conn).unwrap();
    conn.execute_batch(&format!(
        "INSERT INTO libraries (id, track_count) VALUES (1, {TRACKS}); \
         INSERT INTO albums (id, library_id, title, sort_key, artist_sort_key, duration_us, \
             added_at) VALUES (1, 1, 'One', x'', x'', 1, 1), (2, 1, 'Two', x'', x'', 1, 1); \
         INSERT INTO tags (id, library_id, type, name, sort_key) VALUES (7, 1, 'genre', 'Rock', x''); \
         WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < {TRACKS}) \
         INSERT INTO tracks (id, library_id, album_id, file_size, title, sort_key, \
             artist_sort_key, album_sort_key, codec, container, lossless, sample_rate_hz, \
             channels, duration_us, added_at) \
         SELECT i, 1, 2 - i % 2, 1, 'Song ' || i, CAST(i AS BLOB), x'', x'', 'flac', 'flac', 1, \
             44100, 2, 1000000, i FROM n; \
         INSERT INTO track_tags (library_id, track_id, tag_id, tag_name) \
         SELECT 1, id, 7, 'Rock' FROM tracks WHERE id % 3 = 0;"
    ))
    .unwrap();
    conn
}

/// Each track's lyrics: every fifth holds "red" and "sky" apart in a short line, which step one
/// ranks first; the rest hold "red sky" in order in a longer line, which lifting puts first.
fn texts() -> HashMap<i64, Stored> {
    (1..=TRACKS)
        .map(|track| {
            let line = if track % 5 == 0 { "sky red" } else { "red sky at dusk tonight" };
            (track, Stored::new(Some(format!("[Verse]\n{line}\nla la")), None))
        })
        .collect()
}

/// The lyric index of `texts`.
fn lyric_index(texts: &HashMap<i64, Stored>) -> LyricIndex {
    LyricIndex::build(texts.iter().map(|(&track, stored)| (track, stored.lines.clone())))
}

/// The plan of `name` with `params`, for user 1 in library 1.
fn plan(conn: &Connection, name: &str, params: &Value) -> Result<LyricPlan, Error> {
    lyric_plan(conn, 1, 1, name, &params.to_string())
}

/// Whether `plan` keeps `track`, as a lyric index asked with its sets keeps it.
fn plan_keeps(plan: &LyricPlan, track: i64) -> bool {
    plan.exclude.binary_search(&track).is_err()
        && plan.include.as_deref().is_none_or(|only| only.binary_search(&track).is_ok())
}

/// The answer to `name` with `params` as a device gives it: planned, matched in `index`, and
/// answered with the lyrics in `texts` of the window's tracks alone.
fn ask(
    conn: &Connection,
    index: &LyricIndex,
    texts: &HashMap<i64, Stored>,
    name: &str,
    params: &Value,
) -> Value {
    ask_with(conn, index, texts, name, params, None)
}

/// [`ask`], keeping in `missed` what is missing.
fn ask_with(
    conn: &Connection,
    index: &LyricIndex,
    texts: &HashMap<i64, Stored>,
    name: &str,
    params: &Value,
    missed: Option<&MissedLyrics>,
) -> Value {
    let plan = plan(conn, name, params).unwrap();
    assert!(plan.searches, "{params}");
    answer_planned(conn, &plan, index, texts, params, missed)
}

/// The answer to `plan`, of `params`, matched in `index` and answered with the lyrics in `texts`
/// of the window's tracks alone.
fn answer_planned(
    conn: &Connection,
    plan: &LyricPlan,
    index: &LyricIndex,
    texts: &HashMap<i64, Stored>,
    params: &Value,
    missed: Option<&MissedLyrics>,
) -> Value {
    let q = params["q"].as_str().unwrap();
    let keep = |track| plan_keeps(plan, track);
    let window = window(index, q, keep, plan.phrase, plan.after.as_ref(), plan.limit);
    let opened: HashMap<i64, Stored> =
        window.hits.iter().map(|hit| (hit.track, texts[&hit.track].clone())).collect();
    let names = search::index(conn, 1).unwrap();
    let found = LyricOutcome::Searched(LyricsFound { window, texts: &opened });
    let answer = answer_lyrics(conn, plan, Some(&names), found, missed).unwrap();
    serde_json::from_str(&answer).unwrap()
}

/// The track IDs of `items`, lyric matches as a page or section holds them.
fn tracks_of(items: &Value) -> Vec<i64> {
    let items = items.as_array().unwrap();
    items
        .iter()
        .map(|item| item["lyric"]["track"]["id"].as_str().unwrap().parse().unwrap())
        .collect()
}

/// The lyrics section's pages for `q`, `limit` at a time, by their cursors, each as its tracks.
fn walk(conn: &Connection, texts: &HashMap<i64, Stored>, q: &str, limit: usize) -> Vec<Vec<i64>> {
    let index = lyric_index(texts);
    let mut pages = Vec::new();
    let mut cursor: Option<String> = None;
    // More than any walk here takes, so a page that repeats fails rather than hangs.
    for _ in 0..=TRACKS {
        let params =
            json!({ "section": "lyrics", "q": q, "limit": limit, "cursor": cursor.clone() });
        let page = ask(conn, &index, texts, "searchSection", &params);
        assert_eq!(page["total"], TRACKS, "{params}");
        pages.push(tracks_of(&page["items"]));
        match page["nextCursor"].as_str() {
            Some(next) => cursor = Some(next.to_owned()),
            None => return pages,
        }
    }
    panic!("{q} pages on");
}

/// The lyrics section's order for `q` as the server ranks it: every match, lifted when the query
/// wants phrases, and how many were lifted.
fn ranking(texts: &HashMap<i64, Stored>, q: &str) -> (Vec<i64>, usize) {
    let all = lyric_index(texts).search(q, |_| true);
    let ranked = if wants_phrases(q) {
        lift_phrases(q, all, |track| {
            texts.get(&track).map(|stored| stored.lines.iter().map(String::as_str).collect())
        })
    } else {
        RankedLyrics { hits: all, lifted: 0 }
    };
    (ranked.hits.iter().map(|hit| hit.track).collect(), ranked.lifted)
}

#[test]
fn a_phrase_pages_to_its_end_in_the_servers_order_across_the_lift() {
    let (conn, texts) = (device(), texts());
    let (order, lifted) = ranking(&texts, "red sky");
    // Of the first 200 step one gives, the 60 short lines and 140 that hold the phrase, lifted.
    assert_eq!((order.len(), lifted), (300, 140));
    let pages = walk(&conn, &texts, "red sky", 68);
    assert_eq!(pages.concat(), order, "neither repeated nor skipped");
    assert!(pages[..pages.len() - 1].iter().all(|page| page.len() == 68));
    // The third page starts among the lifted and ends past the 200th match.
    assert_eq!(pages[2], order[136..204]);
}

#[test]
fn a_query_that_wants_no_phrase_pages_in_step_ones_order() {
    let (conn, texts) = (device(), texts());
    let (order, lifted) = ranking(&texts, "sky");
    assert_eq!((order.len(), lifted), (300, 0));
    let pages = walk(&conn, &texts, "sky", 68);
    assert_eq!(pages.concat(), order);
    assert_eq!(pages.len(), 5);
}

#[test]
fn a_phrase_whose_total_is_a_multiple_of_the_limit_ends_without_a_cursor() {
    let (conn, texts) = (device(), texts());
    let pages = walk(&conn, &texts, "red sky", 100);
    assert_eq!(pages.len(), 3, "no empty page after the last");
    assert_eq!(pages.concat(), ranking(&texts, "red sky").0);
}

#[test]
fn a_search_shows_the_best_after_the_lift_of_all_it_found() {
    let (conn, texts) = (device(), texts());
    let index = lyric_index(&texts);
    let params = json!({ "q": "red sky", "types": "lyrics", "sectionLimit": 3 });
    let answer = ask(&conn, &index, &texts, "search", &params);
    let section = &answer["sections"][0];
    assert_eq!(section["total"], TRACKS);
    assert_eq!(tracks_of(&section["items"]), ranking(&texts, "red sky").0[..3]);
    assert_eq!(answer["top"], section["items"][0]);
    let line = &section["items"][0]["lyric"];
    assert_eq!(
        (&line["line"]["text"], &line["before"]),
        (&json!("red sky at dusk tonight"), &json!([]))
    );
}

#[test]
fn a_match_whose_lyrics_are_not_given_is_neither_lifted_nor_shown() {
    let (conn, texts) = (device(), texts());
    let index = lyric_index(&texts);
    let params = json!({ "section": "lyrics", "q": "red sky", "limit": 2 });
    let plan = plan(&conn, "searchSection", &params).unwrap();
    let window = window(&index, "red sky", |_| true, plan.phrase, None, plan.limit);
    // Of the tracks holding the phrase only the first is opened, so it alone is lifted; of the
    // two short lines step one ranks first, the first is not opened, so its match is not shown.
    let opened: HashMap<i64, Stored> = [1, 10].map(|track| (track, texts[&track].clone())).into();
    let names = search::index(&conn, 1).unwrap();
    let found = LyricOutcome::Searched(LyricsFound { window, texts: &opened });
    let answer = answer_lyrics(&conn, &plan, Some(&names), found, None);
    let page: Value = serde_json::from_str(&answer.unwrap()).unwrap();
    assert_eq!(tracks_of(&page["items"]), [1], "of the page 1, 5");
    assert_eq!(page["total"], TRACKS);
    let cursor = search::lyric_after(page["nextCursor"].as_str()).unwrap().unwrap();
    assert_eq!(cursor.1.track, 5, "the page ends at the match left out");
}

/// The tracks a names search of `narrowing` shows: every title holds "song".
fn named(conn: &Connection, narrowing: &Value) -> Vec<i64> {
    let mut params = json!({ "section": "tracks", "q": "song", "limit": 1000 });
    params.as_object_mut().unwrap().extend(narrowing.as_object().unwrap().clone());
    let index = search::index(conn, 1).unwrap();
    let page = answer(conn, 1, 1, "searchSection", &params.to_string(), Some(&index), None);
    let page: Value = serde_json::from_str(&page.unwrap()).unwrap();
    let items = page["items"].as_array().unwrap();
    let mut ids: Vec<i64> =
        items.iter().map(|item| item["track"]["id"].as_str().unwrap().parse().unwrap()).collect();
    ids.sort_unstable();
    ids
}

/// Asserts that the plan of a lyric search narrowed by `narrowing`, as a search of every section,
/// one of lyrics alone and a lyrics section, keeps the tracks the names search shows.
fn keeps_what_names_keep(conn: &Connection, narrowing: Value) -> LyricPlan {
    let shown = named(conn, &narrowing);
    let mut last = None;
    for base in [
        json!({ "q": "red sky" }),
        json!({ "q": "red sky", "types": "lyrics" }),
        json!({ "section": "lyrics", "q": "red sky" }),
    ] {
        let name = if base.get("section").is_some() { "searchSection" } else { "search" };
        let mut params = base;
        params.as_object_mut().unwrap().extend(narrowing.as_object().unwrap().clone());
        let plan = plan(conn, name, &params).unwrap();
        let kept: Vec<i64> = (1..=TRACKS).filter(|&track| plan_keeps(&plan, track)).collect();
        assert_eq!(kept, shown, "{params}");
        last = Some(plan);
    }
    last.unwrap()
}

#[test]
fn hidden_tracks_are_left_out_of_the_plan_as_of_names() {
    let conn = device();
    conn.execute_batch(
        "INSERT INTO hidden_tracks (user_id, library_id, track_id, hidden_at) \
         VALUES (1, 1, 7, 1), (1, 1, 3, 2), (2, 1, 4, 3)",
    )
    .unwrap();
    let plan = keeps_what_names_keep(&conn, json!({}));
    assert_eq!((plan.exclude, plan.include), (vec![3, 7], None), "the user's own, ascending");
}

#[test]
fn a_tag_filter_keeps_in_the_plan_what_it_keeps_of_names() {
    let conn = device();
    conn.execute_batch(
        "INSERT INTO hidden_tracks (user_id, library_id, track_id, hidden_at) VALUES (1, 1, 3, 1)",
    )
    .unwrap();
    let plan = keeps_what_names_keep(&conn, json!({ "tagAll": "7" }));
    let tagged: Vec<i64> = (1..=TRACKS).filter(|track| track % 3 == 0).collect();
    assert_eq!(plan.include, Some(tagged));
}

#[test]
fn a_container_keeps_in_the_plan_what_it_holds_of_names() {
    let conn = device();
    let plan = keeps_what_names_keep(&conn, json!({ "within": "album:2" }));
    assert_eq!(plan.include, Some((1..=TRACKS).filter(|track| track % 2 == 0).collect()));
    // Narrowed both ways, only what both keep.
    let plan = keeps_what_names_keep(&conn, json!({ "within": "album:2", "tagAny": "7" }));
    assert_eq!(plan.include, Some((1..=TRACKS).filter(|track| track % 6 == 0).collect()));
}

#[test]
fn a_plan_refuses_what_the_answer_refuses_before_any_lyric_is_asked() {
    let conn = device();
    let index = search::index(&conn, 1).unwrap();
    let tracks_cursor = {
        let params = json!({ "section": "tracks", "q": "song", "limit": 1 });
        let page = answer(&conn, 1, 1, "searchSection", &params.to_string(), Some(&index), None);
        let page: Value = serde_json::from_str(&page.unwrap()).unwrap();
        page["nextCursor"].as_str().unwrap().to_owned()
    };
    let too_many_tags: Vec<String> =
        (1..=crate::tag_filter::MAX_TAGS + 1).map(|id| id.to_string()).collect();
    for (name, params) in [
        ("searchSection", json!({ "section": "lyrics", "q": "red sky", "cursor": tracks_cursor })),
        ("searchSection", json!({ "section": "lyrics", "q": "red sky", "sort": "name" })),
        ("searchSection", json!({ "section": "lyrics", "q": "red sky", "limit": 0 })),
        ("searchSection", json!({ "section": "lyrics", "q": "red sky", "within": "album:999" })),
        (
            "searchSection",
            json!({ "section": "lyrics", "q": "red sky", "tagAny": too_many_tags.join(",") }),
        ),
        ("searchSection", json!({ "section": "lyrics", "q": "" })),
        ("searchSection", json!({ "section": "songs", "q": "red sky" })),
        ("search", json!({ "q": "red sky", "sectionLimit": 51 })),
        ("search", json!({ "q": "red sky", "within": "album:999" })),
    ] {
        let refused = plan(&conn, name, &params).unwrap_err().to_string();
        let answered = answer(&conn, 1, 1, name, &params.to_string(), Some(&index), None);
        assert_eq!(refused, answered.unwrap_err().to_string(), "{params}");
    }
    assert!(plan(&conn, "listTracks", &json!({})).is_err());
}

#[test]
fn a_search_that_asks_for_no_lyrics_or_too_short_a_query_searches_none() {
    let conn = device();
    for (name, params) in [
        ("search", json!({ "q": "re", "types": "lyrics" })),
        ("search", json!({ "q": "r e" })),
        ("search", json!({ "q": "red sky", "types": "tracks,albums" })),
        ("searchSection", json!({ "section": "lyrics", "q": "re" })),
        ("searchSection", json!({ "section": "tracks", "q": "red sky" })),
    ] {
        let plan = plan(&conn, name, &params).unwrap();
        let LyricPlan { searches, phrase, exclude, include, after, limit, .. } = plan;
        assert!(!searches && !phrase && exclude.is_empty(), "{params}");
        assert_eq!((include, after, limit), (None, None, 0), "{params}");
    }
    let plan = plan(&conn, "search", &json!({ "q": "red", "sectionLimit": 7 })).unwrap();
    assert_eq!((plan.searches, plan.phrase, plan.limit), (true, false, 7));
}

#[test]
fn a_window_with_a_total_and_no_hits_answers_an_empty_page_and_no_cursor() {
    let ranked = RankedLyrics { hits: Vec::new(), lifted: 0 };
    assert_eq!(search::lyric_page(&ranked, 0, 5, None, 10), (&[][..], None));
}

/// A device whose every track has lyrics, with a sidecar holding those of each of `held`: a
/// download row whose `extras_rev` is set, and a body.
fn with_sidecar(held: impl IntoIterator<Item = i64>) -> Connection {
    let conn = device();
    conn.execute_batch("UPDATE tracks SET lyrics_kind = 'plain'; ATTACH ':memory:' AS dl").unwrap();
    crate::downloads::create(&conn).unwrap();
    for track in held {
        hold(&conn, track);
    }
    conn
}

/// Holds the lyrics of `track` in the sidecar, as the engine stores them.
fn hold(conn: &Connection, track: i64) {
    conn.execute(
        "INSERT INTO dl.downloads (track_id, wanted, state, extras_rev) VALUES (?1, 1, 'done', 0)",
        [track],
    )
    .unwrap();
    conn.execute("INSERT INTO dl.lyrics VALUES (?1, x'01')", [track]).unwrap();
}

/// The lyrics of `texts` that are of `tracks`.
fn of(texts: &HashMap<i64, Stored>, tracks: impl IntoIterator<Item = i64>) -> HashMap<i64, Stored> {
    tracks.into_iter().map(|track| (track, texts[&track].clone())).collect()
}

/// What `answer` says of the lyrics not searched, if it says anything.
fn coverage_of(answer: &Value) -> Option<&str> {
    answer.get("lyricCoverage").map(|coverage| coverage.as_str().unwrap())
}

/// What a device holding the lyrics `held` and searching them says of `params` as a search of
/// every section, and as the lyrics section.
fn coverage_by(
    conn: &Connection,
    held: &HashMap<i64, Stored>,
    params: Value,
) -> [Option<String>; 2] {
    let index = lyric_index(held);
    let section = {
        let mut section = json!({ "section": "lyrics" });
        section.as_object_mut().unwrap().extend(params.as_object().unwrap().clone());
        section
    };
    [("search", params), ("searchSection", section)].map(|(name, params)| {
        let answer = ask(conn, &index, held, name, &params);
        coverage_of(&answer).map(str::to_owned)
    })
}

/// Both, as the one value they must be.
fn both(coverage: [Option<String>; 2]) -> Option<String> {
    assert_eq!(coverage[0], coverage[1], "a search and its section agree");
    coverage[0].clone()
}

#[test]
fn with_half_the_lyrics_on_the_device_only_those_are_found_and_the_answer_says_partial() {
    let texts = texts();
    let held = of(&texts, (1..=TRACKS).filter(|track| track % 2 == 0));
    let conn = with_sidecar(held.keys().copied());
    let index = lyric_index(&held);
    let page =
        ask(&conn, &index, &held, "searchSection", &json!({ "section": "lyrics", "q": "sky" }));
    assert_eq!(page["total"], TRACKS / 2);
    assert_eq!(coverage_of(&page), Some("partial"));
    let answer = ask(&conn, &index, &held, "search", &json!({ "q": "sky" }));
    assert_eq!(coverage_of(&answer), Some("partial"));
    assert_eq!(answer["sections"][0]["total"], TRACKS / 2);
}

#[test]
fn with_every_lyric_held_the_answer_says_nothing() {
    let texts = texts();
    let conn = with_sidecar(1..=TRACKS);
    assert_eq!(both(coverage_by(&conn, &texts, json!({ "q": "sky" }))), None);
}

#[test]
fn a_hidden_track_whose_lyrics_are_not_held_is_not_missed() {
    let texts = texts();
    let held = of(&texts, (1..=TRACKS).filter(|&track| track != 7));
    let conn = with_sidecar(held.keys().copied());
    assert_eq!(both(coverage_by(&conn, &held, json!({ "q": "sky" }))).as_deref(), Some("partial"));
    conn.execute("INSERT INTO hidden_tracks VALUES (1, 1, 7, 1)", []).unwrap();
    assert_eq!(both(coverage_by(&conn, &held, json!({ "q": "sky" }))), None);
    // Narrowed to the album that holds it, which is then checked over its own tracks.
    let album = json!({ "q": "sky", "within": "album:1" });
    assert_eq!(both(coverage_by(&conn, &held, album)), None);
    // Another user's hiding does not leave it out.
    conn.execute("DELETE FROM hidden_tracks", []).unwrap();
    conn.execute("INSERT INTO hidden_tracks VALUES (2, 1, 7, 1)", []).unwrap();
    assert_eq!(both(coverage_by(&conn, &held, json!({ "q": "sky" }))).as_deref(), Some("partial"));
}

#[test]
fn a_search_within_a_container_or_under_a_tag_is_missing_only_what_it_keeps() {
    let texts = texts();
    // The even tracks, album 2, are all held, and of the odd ones, album 1, all but the multiples
    // of three, which carry the tag, are.
    let held = of(&texts, (1..=TRACKS).filter(|track| track % 2 == 0 || track % 3 != 0));
    let conn = with_sidecar(held.keys().copied());
    let covered = |params| both(coverage_by(&conn, &held, params));
    assert_eq!(covered(json!({ "q": "sky" })).as_deref(), Some("partial"));
    assert_eq!(covered(json!({ "q": "sky", "within": "album:2" })), None);
    assert_eq!(covered(json!({ "q": "sky", "within": "album:1" })).as_deref(), Some("partial"));
    assert_eq!(covered(json!({ "q": "sky", "tagAll": "7" })).as_deref(), Some("partial"));
    // Narrowed both ways, the even multiples of three are all held.
    let params = json!({ "q": "sky", "within": "album:2", "tagAll": "7" });
    assert_eq!(covered(params), None);
    // Held but for one of them, the tag is missing a lyric of the tracks it carries.
    let all_but_one = of(&texts, (1..=TRACKS).filter(|&track| track != 9));
    let conn = with_sidecar(all_but_one.keys().copied());
    let covered = |params| both(coverage_by(&conn, &all_but_one, params));
    assert_eq!(covered(json!({ "q": "sky", "tagAll": "7" })).as_deref(), Some("partial"));
    assert_eq!(covered(json!({ "q": "sky", "within": "album:1" })).as_deref(), Some("partial"));
    assert_eq!(covered(json!({ "q": "sky", "within": "album:2" })), None);
}

#[test]
fn a_kept_track_with_lyrics_and_no_extras_rev_is_missed_and_one_with_it_is_not() {
    let texts = texts();
    let conn = with_sidecar(1..=TRACKS);
    assert_eq!(both(coverage_by(&conn, &texts, json!({ "q": "sky" }))), None);
    // A revision behind the track's leaves `extras_rev` unset, though the body is still there.
    conn.execute("UPDATE dl.downloads SET extras_rev = NULL WHERE track_id = 5", []).unwrap();
    assert_eq!(both(coverage_by(&conn, &texts, json!({ "q": "sky" }))).as_deref(), Some("partial"));
    assert_eq!(
        both(coverage_by(&conn, &texts, json!({ "q": "sky", "within": "album:2" }))),
        None,
        "track 5 is of album 1"
    );
    // An empty body says the server had none: with `extras_rev` set, the lyrics are held.
    conn.execute("UPDATE dl.downloads SET extras_rev = 3 WHERE track_id = 5", []).unwrap();
    conn.execute("UPDATE dl.lyrics SET body = x'' WHERE track_id = 5", []).unwrap();
    assert_eq!(both(coverage_by(&conn, &texts, json!({ "q": "sky" }))), None);
}

#[test]
fn with_no_sidecar_attached_nothing_is_held() {
    let texts = texts();
    let conn = device();
    conn.execute("UPDATE tracks SET lyrics_kind = 'synced' WHERE id = 2", []).unwrap();
    assert_eq!(both(coverage_by(&conn, &texts, json!({ "q": "sky" }))).as_deref(), Some("partial"));
}

/// The plan of `name` with `params`, answered with `outcome`.
fn in_state(conn: &Connection, name: &str, params: &Value, outcome: LyricOutcome) -> Value {
    let plan = plan(conn, name, params).unwrap();
    let names = search::index(conn, 1).unwrap();
    let answer = answer_lyrics(conn, &plan, Some(&names), outcome, None);
    serde_json::from_str(&answer.unwrap()).unwrap()
}

/// What the names alone of `name` with `params` say, its lyrics not searched: `indexing` or not.
fn unsearched(conn: &Connection, name: &str, params: &Value, indexing: bool) -> Option<String> {
    let outcome = if indexing { LyricOutcome::Indexing } else { LyricOutcome::NotSearched };
    coverage_of(&in_state(conn, name, params, outcome)).map(str::to_owned)
}

#[test]
fn an_index_being_built_or_not_searched_gives_the_names_alone_with_its_word() {
    let conn = with_sidecar(1..=TRACKS);
    let names = search::index(&conn, 1).unwrap();
    for (name, params) in [
        ("search", json!({ "q": "song 1" })),
        ("search", json!({ "q": "song 1", "types": "lyrics" })),
        ("searchSection", json!({ "section": "lyrics", "q": "song 1" })),
    ] {
        let mut plain: Value = serde_json::from_str(
            &answer(&conn, 1, 1, name, &params.to_string(), Some(&names), None).unwrap(),
        )
        .unwrap();
        for (outcome, word) in
            [(LyricOutcome::Indexing, "indexing"), (LyricOutcome::NotSearched, "partial")]
        {
            let answered = in_state(&conn, name, &params, outcome);
            assert_eq!(coverage_of(&answered), Some(word), "{params}");
            plain.as_object_mut().unwrap().remove("lyricCoverage");
            let mut answered = answered;
            answered.as_object_mut().unwrap().remove("lyricCoverage");
            assert_eq!(answered, plain, "{params}: the names alone");
        }
    }
}

#[test]
fn the_names_alone_say_partial_exactly_when_a_kept_track_has_lyrics() {
    let conn = with_sidecar(1..=TRACKS);
    conn.execute("UPDATE tracks SET lyrics_kind = 'none' WHERE id <> 7", []).unwrap();
    let all = json!({ "q": "sky" });
    let section = json!({ "section": "lyrics", "q": "sky" });
    for (name, params) in [("search", &all), ("searchSection", &section)] {
        // Held or not, lyrics not searched are not searched.
        assert_eq!(unsearched(&conn, name, params, false).as_deref(), Some("partial"));
        let album = narrowed(params, json!({ "within": "album:2" }));
        assert_eq!(unsearched(&conn, name, &album, false), None, "track 7 is of album 1");
        assert_eq!(unsearched(&conn, name, &album, true).as_deref(), Some("indexing"));
    }
    conn.execute("INSERT INTO hidden_tracks VALUES (1, 1, 7, 1)", []).unwrap();
    assert_eq!(unsearched(&conn, "search", &all, false), None, "the one with lyrics is hidden");
}

/// `params` with the narrowing `by` added.
fn narrowed(params: &Value, by: Value) -> Value {
    let mut params = params.clone();
    params.as_object_mut().unwrap().extend(by.as_object().unwrap().clone());
    params
}

#[test]
fn a_library_with_no_lyrics_misses_none_and_its_names_alone_say_nothing() {
    let texts = texts();
    let conn = device();
    assert_eq!(both(coverage_by(&conn, &texts, json!({ "q": "sky" }))), None);
    for (name, params) in [
        ("search", json!({ "q": "sky" })),
        ("searchSection", json!({ "section": "lyrics", "q": "sky" })),
    ] {
        assert_eq!(unsearched(&conn, name, &params, false), None, "{params}");
    }
}

#[test]
fn a_search_that_searches_no_lyrics_says_nothing_in_any_state() {
    let conn = with_sidecar([]);
    let empty = || Window { total: 0, at: 0, hits: Vec::new() };
    let texts = HashMap::new();
    for (name, params) in [
        ("search", json!({ "q": "re" })),
        ("search", json!({ "q": "red sky", "types": "tracks,albums" })),
        ("searchSection", json!({ "section": "lyrics", "q": "re" })),
        ("searchSection", json!({ "section": "tracks", "q": "song" })),
    ] {
        let searched = LyricOutcome::Searched(LyricsFound { window: empty(), texts: &texts });
        for outcome in [searched, LyricOutcome::Indexing, LyricOutcome::NotSearched] {
            let answered = in_state(&conn, name, &params, outcome);
            assert_eq!(coverage_of(&answered), None, "{params}");
        }
    }
}

#[test]
fn the_answer_reads_nothing_the_plan_read_again() {
    let texts = texts();
    // Every lyric is held but track 7's.
    let held = of(&texts, (1..=TRACKS).filter(|&track| track != 7));
    let conn = with_sidecar(held.keys().copied());
    let index = lyric_index(&held);
    let params = json!({ "q": "song 7", "types": "lyrics,tracks" });
    let plan = plan(&conn, "search", &params).unwrap();
    // Track 7 is hidden after the plan, which kept it: the answer keeps it still.
    conn.execute("INSERT INTO hidden_tracks VALUES (1, 1, 7, 1)", []).unwrap();
    let answer = answer_planned(&conn, &plan, &index, &held, &params, None);
    assert_eq!(coverage_of(&answer), Some("partial"), "track 7 kept, and not held");
    assert_eq!(answer["top"]["track"]["id"], "7", "the name of track 7 shown");
    // Planned again, the hide is seen.
    let answer = ask(&conn, &index, &held, "search", &params);
    assert_eq!(coverage_of(&answer), None);
    assert_ne!(answer["top"]["track"]["id"], "7");
}

/// A device of three tracks, in memory shared by name, so that a second connection can change a
/// row without the first's count of changes seeing it. Tracks 1 and 2 have lyrics, which the
/// sidecar holds; track 3 has none. The lyrics of the three, and the second connection.
fn shared_device(uri: &str) -> (Connection, Connection, HashMap<i64, Stored>) {
    let conn = Connection::open(uri).unwrap();
    let other = Connection::open(uri).unwrap();
    create_schema(&conn).unwrap();
    conn.execute_batch(
        "INSERT INTO libraries (id, track_count) VALUES (1, 3); \
         INSERT INTO albums (id, library_id, title, sort_key, artist_sort_key, duration_us, \
             added_at) VALUES (1, 1, 'One', x'', x'', 1, 1); \
         INSERT INTO tracks (id, library_id, album_id, file_size, title, sort_key, \
             artist_sort_key, album_sort_key, codec, container, lossless, sample_rate_hz, \
             channels, duration_us, added_at, lyrics_kind) \
         SELECT i, 1, 1, 1, 'Song ' || i, CAST(i AS BLOB), x'', x'', 'flac', 'flac', 1, 44100, 2, \
             1000000, i, iif(i = 3, 'none', 'plain') \
             FROM (SELECT 1 AS i UNION SELECT 2 UNION SELECT 3); \
         ATTACH ':memory:' AS dl",
    )
    .unwrap();
    crate::downloads::create(&conn).unwrap();
    hold(&conn, 1);
    hold(&conn, 2);
    (conn, other, of(&texts(), 1..=3))
}

#[test]
fn every_lyric_held_is_kept_until_a_write_through_the_connection() {
    let (conn, other, texts) = shared_device("file:all_held_kept?mode=memory&cache=shared");
    let index = lyric_index(&texts);
    let missed = MissedLyrics::default();
    let covered = |params: Value| {
        let answer = ask_with(&conn, &index, &texts, "search", &params, Some(&missed));
        coverage_of(&answer).map(str::to_owned)
    };
    let (all, album) = (json!({ "q": "sky" }), json!({ "q": "sky", "within": "album:1" }));
    assert_eq!(covered(all.clone()), None);
    // Track 3 gains lyrics it does not hold, behind the connection's back.
    other.execute("UPDATE tracks SET lyrics_kind = 'plain' WHERE id = 3", []).unwrap();
    assert_eq!(covered(all.clone()), None, "kept: no track is read again");
    assert_eq!(covered(album.clone()), None, "kept for a narrowed search too");
    conn.execute("INSERT INTO hidden_tracks VALUES (2, 1, 1, 1)", []).unwrap();
    assert_eq!(covered(all).as_deref(), Some("partial"), "a write through it asks again");
    assert_eq!(covered(album).as_deref(), Some("partial"));
}

#[test]
fn a_lyric_stored_or_forgotten_or_a_track_hidden_changes_the_next_search() {
    let (conn, _other, texts) = shared_device("file:all_held_writes?mode=memory&cache=shared");
    let index = lyric_index(&texts);
    let missed = MissedLyrics::default();
    let covered = || {
        let params = json!({ "q": "sky" });
        let answer = ask_with(&conn, &index, &texts, "search", &params, Some(&missed));
        coverage_of(&answer).map(str::to_owned)
    };
    assert_eq!(covered(), None);
    conn.execute("UPDATE tracks SET lyrics_kind = 'synced' WHERE id = 3", []).unwrap();
    assert_eq!(covered().as_deref(), Some("partial"), "a track gained lyrics");
    hold(&conn, 3);
    assert_eq!(covered(), None, "a lyric stored");
    conn.execute("UPDATE dl.downloads SET wanted = 0 WHERE track_id = 3", []).unwrap();
    crate::downloads::forget(&conn, &[3]).unwrap();
    assert_eq!(covered().as_deref(), Some("partial"), "a lyric forgotten");
    conn.execute("INSERT INTO hidden_tracks VALUES (1, 1, 3, 1)", []).unwrap();
    assert_eq!(covered(), None, "a track hidden");
}

#[test]
fn a_sidecar_detached_after_every_lyric_was_held_changes_the_next_search() {
    let (conn, _other, texts) = shared_device("file:all_held_detach?mode=memory&cache=shared");
    let index = lyric_index(&texts);
    let missed = MissedLyrics::default();
    let covered = || {
        let params = json!({ "q": "sky" });
        let answer = ask_with(&conn, &index, &texts, "search", &params, Some(&missed));
        coverage_of(&answer).map(str::to_owned)
    };
    assert_eq!(covered(), None);
    conn.execute_batch("DETACH DATABASE dl").unwrap();
    assert_eq!(covered().as_deref(), Some("partial"), "no sidecar holds nothing");
}

/// [`shared_device`] with track 3 on a second album, with lyrics the sidecar does not hold:
/// album 1 holds all its lyrics and album 2 misses one.
fn shared_device_missing(uri: &str) -> (Connection, Connection, HashMap<i64, Stored>) {
    let (conn, other, texts) = shared_device(uri);
    conn.execute_batch(
        "INSERT INTO albums (id, library_id, title, sort_key, artist_sort_key, duration_us, \
             added_at) VALUES (2, 1, 'Two', x'', x'', 1, 1); \
         UPDATE tracks SET album_id = 2, lyrics_kind = 'plain' WHERE id = 3",
    )
    .unwrap();
    (conn, other, texts)
}

/// What a search of `params` says of the lyrics not searched, asked with `missed` as its memo.
fn covered_with(
    conn: &Connection,
    texts: &HashMap<i64, Stored>,
    missed: &MissedLyrics,
    params: Value,
) -> Option<String> {
    let answer = ask_with(conn, &lyric_index(texts), texts, "search", &params, Some(missed));
    coverage_of(&answer).map(str::to_owned)
}

#[test]
fn a_narrowed_search_whose_lyrics_are_all_held_does_not_make_an_unnarrowed_one_say_nothing() {
    let (conn, _other, texts) =
        shared_device_missing("file:missed_narrowed_then_all?mode=memory&cache=shared");
    let missed = MissedLyrics::default();
    let album_one = json!({ "q": "sky", "within": "album:1" });
    assert_eq!(covered_with(&conn, &texts, &missed, album_one), None);
    let all = json!({ "q": "sky" });
    assert_eq!(covered_with(&conn, &texts, &missed, all).as_deref(), Some("partial"));
}

#[test]
fn the_same_scope_asked_again_reads_nothing_more_until_a_write_through_the_connection() {
    let (conn, other, texts) =
        shared_device_missing("file:missed_same_scope?mode=memory&cache=shared");
    let missed = MissedLyrics::default();
    let album_two = |q: &str| json!({ "q": q, "within": "album:2" });
    assert_eq!(covered_with(&conn, &texts, &missed, album_two("sky")).as_deref(), Some("partial"));
    // Track 3 loses its lyrics behind the connection's back: a read would find none missing.
    other.execute("UPDATE tracks SET lyrics_kind = 'none' WHERE id = 3", []).unwrap();
    assert_eq!(
        covered_with(&conn, &texts, &missed, album_two("sky r")).as_deref(),
        Some("partial"),
        "the next keystroke of the scope reads nothing"
    );
    conn.execute("UPDATE libraries SET track_count = 3", []).unwrap();
    assert_eq!(
        covered_with(&conn, &texts, &missed, album_two("sky red")),
        None,
        "a write asks again"
    );
}

#[test]
fn another_scope_reads_again_and_is_never_given_the_answer_of_the_first() {
    let (conn, other, texts) =
        shared_device_missing("file:missed_other_scope?mode=memory&cache=shared");
    let missed = MissedLyrics::default();
    let (one, two) =
        (json!({ "q": "sky", "within": "album:1" }), json!({ "q": "sky", "within": "album:2" }));
    assert_eq!(covered_with(&conn, &texts, &missed, two.clone()).as_deref(), Some("partial"));
    other.execute("UPDATE tracks SET lyrics_kind = 'none' WHERE id = 3", []).unwrap();
    assert_eq!(covered_with(&conn, &texts, &missed, one), None, "album 1's own answer");
    assert_eq!(covered_with(&conn, &texts, &missed, two), None, "album 2 was read again with it");
}

#[test]
fn a_track_with_no_lyrics_is_not_missed_in_an_album_whose_lyrics_are_all_held() {
    let texts = texts();
    let conn = with_sidecar(2..=TRACKS);
    conn.execute("UPDATE tracks SET lyrics_kind = 'none' WHERE id = 1", []).unwrap();
    let album = json!({ "q": "sky", "within": "album:1" });
    assert_eq!(both(coverage_by(&conn, &texts, album)), None);
}
