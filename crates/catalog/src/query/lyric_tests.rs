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
    let plan = plan(conn, name, params).unwrap();
    assert!(plan.searches, "{params}");
    let q = params["q"].as_str().unwrap();
    let keep = |track| plan_keeps(&plan, track);
    let window = window(index, q, keep, plan.phrase, plan.after.as_ref(), plan.limit);
    let opened: HashMap<i64, Stored> =
        window.hits.iter().map(|hit| (hit.track, texts[&hit.track].clone())).collect();
    let names = search::index(conn, 1).unwrap();
    let found = LyricsFound { window, texts: &opened };
    let answer = answer_lyrics(conn, 1, 1, name, &params.to_string(), Some(&names), found).unwrap();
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
    let found = LyricsFound { window, texts: &opened };
    let answer =
        answer_lyrics(&conn, 1, 1, "searchSection", &params.to_string(), Some(&names), found);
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
        assert_eq!(plan(&conn, name, &params).unwrap(), LyricPlan::default(), "{params}");
    }
    let plan = plan(&conn, "search", &json!({ "q": "red", "sectionLimit": 7 })).unwrap();
    assert_eq!((plan.searches, plan.phrase, plan.limit), (true, false, 7));
}

#[test]
fn a_window_with_a_total_and_no_hits_answers_an_empty_page_and_no_cursor() {
    let ranked = RankedLyrics { hits: Vec::new(), lifted: 0 };
    assert_eq!(search::lyric_page(&ranked, 0, 5, None, 10), (&[][..], None));
}
