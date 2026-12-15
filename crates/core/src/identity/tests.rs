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
        ("feat. in an artist name", "Song", vec!["A feat. B"], one("song a")),
        ("ft. in an artist name", "Song", vec!["A ft. B"], one("song a")),
        ("featuring in an artist name", "Song", vec!["A featuring B"], one("song a")),
        ("bracketed feat. in an artist name", "Song", vec!["A (feat. B)"], one("song a")),
        ("an artist name opening with feat.", "Song", vec!["Feat. B"], one("song featb")),
        (
            "a band named Little Feat",
            "Song",
            vec!["Little Feat & Bonnie Raitt"],
            one("song littlefeatbonnieraitt"),
        ),
        (
            "Little Feat feat. a guest",
            "Song",
            vec!["Little Feat feat. Emmylou Harris"],
            one("song littlefeat"),
        ),
        ("an undotted ft in an artist", "Song", vec!["X ft B"], one("song xftb")),
        ("a bracketed undotted ft in an artist", "Song", vec!["X [ft B]"], one("song x")),
        ("an artist named Feather", "Song", vec!["Feather"], one("song feather")),
        ("an artist named Ftp", "Song", vec!["Ftp Crew"], one("song ftpcrew")),
        ("a kept bracket in an artist name", "Song", vec!["X (Band)"], one("song xband")),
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
fn a_feature_in_the_artist_tag_is_found_either_way() {
    let in_artist = keys("Song", &["A feat. B"]);
    let in_title = keys("Song (feat. B)", &["A"]);
    let in_credit = keys("Song", &["A", "B"]);
    assert_eq!(in_artist, in_title);
    assert_eq!(in_artist.first_artist, in_credit.first_artist);
    assert!(in_artist.shares(&in_credit));
    assert!(in_credit.shares(&in_artist));
}

#[test]
fn a_long_title_is_folded_in_linear_time() {
    // Quadratic folding would take minutes at this size, even in a release build.
    let started = std::time::Instant::now();
    for unit in ["a ", "(", "[(", "feat ", "a ("] {
        let long = unit.repeat(100_000);
        let _ = keys(&long, &["A"]);
        let _ = keys("Song", &[long.as_str()]);
    }
    assert!(started.elapsed().as_secs() < 60, "folding took {:?}", started.elapsed());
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

#[test]
fn canonical_forms() {
    let isrc = |v| canonical_identifier("isrc", v).map(Cow::into_owned);
    let mbid = |v| canonical_identifier("musicbrainz.recording", v).map(Cow::into_owned);
    // uppercases an ISRC and drops its hyphens and spaces
    assert_eq!(isrc("us-rc1 76-12345").as_deref(), Some("USRC17612345"));
    assert_eq!(isrc(" USRC17612345\n").as_deref(), Some("USRC17612345"));
    assert!(matches!(
        canonical_identifier("isrc", "USRC17612345"),
        Some(Cow::Borrowed("USRC17612345"))
    ));
    // lowercases a recording ID
    let id = "B9AD642E-B012-41C7-B72A-956960B8B0A6";
    let lower = "b9ad642e-b012-41c7-b72a-956960b8b0a6";
    assert_eq!(mbid(id).as_deref(), Some(lower));
    assert!(matches!(canonical_identifier("musicbrainz.recording", lower), Some(Cow::Borrowed(_))));
    // refuses a 13-digit barcode as an ISRC
    assert_eq!(isrc("0602547924162"), None);
    // uppercases ASCII only: "ß" does not become "SS"
    assert_eq!(isrc("ßRC17612345"), None);
    // refuses a non-UUID as a recording ID
    assert_eq!(mbid("not-a-uuid"), None);
    assert_eq!(mbid("b9ad642eb01241c7b72a956960b8b0a6"), None);
    // returns any other scheme's value untouched
    assert!(matches!(
        canonical_identifier("spotify.track", " 0602 547-X "),
        Some(Cow::Borrowed(" 0602 547-X "))
    ));
}
