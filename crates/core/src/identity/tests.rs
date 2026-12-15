use super::*;

fn keys(title: &str, artists: &[&str]) -> MatchKeys {
    match_keys(title, artists)
}

/// Both keys of a one-artist track are the same string, so a table can list one.
fn one(key: &str) -> MatchKeys {
    MatchKeys { full: Some(key.to_owned()), first_artist: Some(key.to_owned()) }
}

#[test]
fn recipe() {
    // (step, title, artists, expected)
    let table: Vec<(&str, &str, Vec<&str>, MatchKeys)> = vec![
        ("case and accents", "Café DEL Mar", vec!["Beyoncé"], one("cafedelmar beyonce")),
        ("feat. against the artist list", "Song (feat. B)", vec!["A"], one("song a")),
        ("bare feat.", "Song feat. B", vec!["A"], one("song a")),
        ("bracketed ft.", "Song [ft. B]", vec!["A"], one("song a")),
        ("featuring", "Song Featuring B", vec!["A"], one("song a")),
        ("feat. before a kept bracket", "Song feat. B (Live)", vec!["A"], one("songlive a")),
        (
            "feat. suffix keeps a later bracket",
            "Song - feat. B (Remix)",
            vec!["A"],
            one("songremix a"),
        ),
        ("ft. suffix keeps a later bracket", "Song - ft. B [Live]", vec!["A"], one("songlive a")),
        ("feat. suffix alone dropped", "Song - feat. B", vec!["A"], one("song a")),
        ("a word starting with feat", "Feather", vec!["A"], one("feather a")),
        ("a word starting with ft", "Ftp Song", vec!["A"], one("ftpsong a")),
        ("- 2009 Remaster dropped", "Song - 2009 Remaster", vec!["A"], one("song a")),
        ("- Remastered 2009 dropped", "Song - Remastered 2009", vec!["A"], one("song a")),
        ("(Remastered 2011) dropped", "Song (Remastered 2011)", vec!["A"], one("song a")),
        ("(Album Version) dropped", "Song (Album Version)", vec!["A"], one("song a")),
        ("[Explicit] dropped", "Song [Explicit]", vec!["A"], one("song a")),
        ("(Deluxe Edition) dropped", "Song (Deluxe Edition)", vec!["A"], one("song a")),
        ("(Bonus Track) dropped", "Song (Bonus Track)", vec!["A"], one("song a")),
        ("(Live) kept", "Song (Live)", vec!["A"], one("songlive a")),
        ("(Acoustic) kept", "Song (Acoustic)", vec!["A"], one("songacoustic a")),
        (
            "(Taylor's Version) kept",
            "Song (Taylor's Version)",
            vec!["A"],
            one("songtaylorsversion a"),
        ),
        ("(Instrumental) kept", "Song (Instrumental)", vec!["A"], one("songinstrumental a")),
        ("(Remix) kept", "Song (Remix)", vec!["A"], one("songremix a")),
        ("Pt. 2 kept", "Song Pt. 2", vec!["A"], one("songpt2 a")),
        ("a suffix that is not noise kept", "Song - Live", vec!["A"], one("songlive a")),
        (
            "noise beside other words kept",
            "Song (Live, Remastered 2011)",
            vec!["A"],
            one("songliveremastered2011 a"),
        ),
        ("article on title and artist", "The Song", vec!["The Beatles"], one("song beatles")),
        ("article alone kept", "The", vec!["A"], one("the a")),
        ("punctuation", "Don't Stop!", vec!["AC/DC"], one("dontstop acdc")),
        ("a separator no key can hold", "ab", vec!["c"], one("ab c")),
        (
            "artists sorted for full, first as listed",
            "T",
            vec!["B", "A", "b"],
            MatchKeys { full: Some("t a b".to_owned()), first_artist: Some("t b".to_owned()) },
        ),
        ("CJK whole", "夜に駆ける", vec!["YOASOBI"], one("夜に駆ける yoasobi")),
        ("voiced kana whole", "ばびぶべぼ", vec!["ゔ"], one("ばびぶべぼ ゔ")),
        ("Indic whole", "नमस्ते", vec!["अरिजीत सिंह"], one("नमस्ते अरिजीतसिंह")),
        ("an empty title gives no key", "!!!", vec!["A"], MatchKeys::default()),
        ("a title of only noise gives no key", "[Explicit]", vec!["A"], MatchKeys::default()),
        ("no artist gives no key", "Song", vec![], MatchKeys::default()),
        ("an artist of punctuation gives no key", "Song", vec!["...", ""], MatchKeys::default()),
    ];
    for (step, title, artists, expected) in table {
        let got = keys(title, &artists);
        assert_eq!(got, expected, "step: {step} ({title:?} by {artists:?})");
    }
}

#[test]
fn let_it_be() {
    let a = keys("Let It Be", &["The Beatles"]);
    let b = keys("Let It Be - Remastered 2009", &["Beatles"]);
    assert!(a.shares(&b));
    assert!(b.shares(&a));
}

#[test]
fn a_live_take_differs() {
    let studio = keys("Let It Be", &["The Beatles"]);
    assert!(!studio.shares(&keys("Let It Be (Live)", &["The Beatles"])));
    assert!(!studio.shares(&keys("Let It Be - Live", &["The Beatles"])));
}

#[test]
fn a_feature_is_found_either_way() {
    let in_title = keys("Song (feat. B)", &["A"]);
    let in_credit = keys("Song", &["A", "B"]);
    assert_ne!(in_title.full, in_credit.full);
    assert_eq!(in_title.first_artist, in_credit.first_artist);
    assert!(in_title.shares(&in_credit));
}

#[test]
fn no_key_shares_nothing() {
    let none = MatchKeys::default();
    assert!(!none.shares(&none.clone()));
    assert!(!none.shares(&keys("Song", &["A"])));
    assert!(!keys("", &["A"]).shares(&keys("", &["A"])));
}

#[test]
fn durations() {
    let tolerance = DURATION_TOLERANCE_MS;
    assert!(durations_agree(Some(200_000), Some(200_000 + tolerance), tolerance));
    assert!(durations_agree(Some(200_000 + tolerance), Some(200_000), tolerance));
    assert!(!durations_agree(Some(200_000), Some(200_000 + tolerance + 1), tolerance));
    assert!(!durations_agree(Some(0), Some(u64::MAX), tolerance));
    assert!(durations_agree(None, Some(1), tolerance));
    assert!(durations_agree(Some(1), None, tolerance));
    assert!(durations_agree(None, None, tolerance));
}
