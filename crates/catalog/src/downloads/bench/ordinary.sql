-- Reshapes the scale file's one library to an ordinary shape for the status benches (native
-- `downloads::bench` and the browser's `status` phase): albums of 12 tracks, artists of 4 albums
-- (48 tracks) credited on each track and as album artist, and one artist of the first 1,667 albums
-- (20,004 tracks), as a "Various Artists" would be. One album in a hundred is a track short (its
-- first track missing) and one track in 10,000 is hidden. It rewrites only what a status reads,
-- each row from the tracks' order by ID, so running it twice gives the same file.
CREATE TEMP TABLE ordinal AS SELECT id, row_number() OVER (ORDER BY id) - 1 AS r FROM tracks;

UPDATE tracks SET album_id = o.r / 12 + 1,
    missing_since = iif((o.r / 12) % 100 = 0 AND o.r % 12 = 0, 1, NULL)
FROM temp.ordinal o WHERE o.id = tracks.id;

DELETE FROM albums;
INSERT INTO albums (id, library_id, sort_key, artist_sort_key, track_count, available_track_count,
    added_at)
SELECT album_id, library_id, CAST(printf('%08d', album_id) AS BLOB), x'', count(*),
    count(*) FILTER (WHERE missing_since IS NULL), 0
FROM tracks GROUP BY album_id;

DELETE FROM album_artists;
INSERT INTO album_artists (library_id, album_id, position, artist_id)
SELECT library_id, id, 0, iif(id <= 1667, 1, 2 + (id - 1668) / 4) FROM albums;

DELETE FROM track_artists;
INSERT INTO track_artists (library_id, track_id, position, artist_id)
SELECT t.library_id, t.id, 0, b.artist_id
FROM tracks t JOIN album_artists b ON b.album_id = t.album_id;

DELETE FROM artists;
INSERT INTO artists (id, library_id, sort_key, album_count, track_count, available_track_count,
    added_at)
SELECT b.artist_id, b.library_id, CAST(printf('%08d', b.artist_id) AS BLOB), count(*),
    sum(al.track_count), sum(al.available_track_count), 0
FROM album_artists b JOIN albums al ON al.id = b.album_id GROUP BY b.artist_id;

DELETE FROM hidden_tracks;
INSERT INTO hidden_tracks (user_id, library_id, track_id, hidden_at)
SELECT 1, t.library_id, t.id, 0 FROM temp.ordinal o JOIN tracks t ON t.id = o.id
WHERE o.r % 10000 = 5000;

UPDATE libraries SET track_count = (SELECT count(*) FROM tracks),
    album_count = (SELECT count(*) FROM albums), artist_count = (SELECT count(*) FROM artists);

DROP TABLE temp.ordinal;
