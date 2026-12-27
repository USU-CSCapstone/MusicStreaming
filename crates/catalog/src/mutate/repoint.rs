//! Moving one user's places from one track to another, as joining two tracks does
//! (`design/identity.md` §2, Absorb): their playlist items point at the other track in place, a
//! like moves unless the user hid the other track or likes it already, and a hide moves only onto
//! a replacement. It is written as the user's own edits are, so each row it changes is reported
//! as an [`Effect`] like theirs, and it returns what it did, with the times it carried, for a
//! record that can put it back.

use rusqlite::{OptionalExtension, params};

use super::like::{duration, holds};
use super::{Effect, Error, Writer};
use crate::liked;
use crate::sync::Kind;

/// Which of the source track's places a [`Writer::repoint`] moves.
#[derive(Debug, Clone, Copy)]
pub enum Places<'a> {
    /// Every item of the source in the user's playlists in the library, Liked Songs among them,
    /// and the source's hide, which moves when the target is a `replacement` and is dropped
    /// otherwise.
    All { replacement: bool },
    /// Only these items, each `(playlist, key)`. One that is not in a playlist of the user's in
    /// the library, or does not hold the source, is passed over, and the source's hide stays.
    Only(&'a [(i64, i64)]),
}

/// A playlist item a re-point touched, and when it was added: for an item of Liked Songs, when
/// the track was liked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Place {
    pub playlist: i64,
    pub key: i64,
    pub added_at: i64,
}

/// What became of the source's like or hide.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fate<T> {
    /// It is the target's now, as it was.
    Moved(T),
    /// It is gone.
    Dropped(T),
}

/// What a re-point did, each with the time it carried.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Repointed {
    /// The items that held the source and hold the target now, in place, by playlist and key: a
    /// like that moved is among them.
    pub items: Vec<Place>,
    /// Each item of the source in the user's Liked Songs it reached, by key: moved, and so among
    /// `items`, or dropped, its item deleted.
    pub likes: Vec<Fate<Place>>,
    /// The source's hide and its `hidden_at`, when it moved or was dropped.
    pub hide: Option<Fate<i64>>,
}

/// An item of the source a re-point reached.
struct Found {
    place: Place,
    liked: bool,
}

impl Writer<'_> {
    /// Points the user's `places` of track `from` at track `to`, both tracks of the library.
    /// Each item keeps its key and its time, and each playlist whose items changed has its count,
    /// duration and artwork follow, and moves on a version, as an edit of the user's would. The
    /// like rule: an item of Liked Songs moves unless the user hid `to`, or Liked Songs holds
    /// `to` already, or held it once this write moved one, and is deleted otherwise, so a like is
    /// kept once and never crosses a hide. The hide rule ([`Places::All`] only): the source's
    /// hide moves when `to` is a replacement, unless the user hid or likes `to` already, whose
    /// own marks win; otherwise it is dropped. Reports each row it changes; `from`'s loss of a
    /// like or a hide is reported before `to`'s gain. A track the library does not have is
    /// [`Error::NotFound`], and `from` and `to` the same track [`Error::Invalid`]; nothing is
    /// written then.
    pub fn repoint(&mut self, from: i64, to: i64, places: Places) -> Result<Repointed, Error> {
        if from == to {
            return Err(Error::Invalid("A track cannot be re-pointed onto itself.".to_owned()));
        }
        let duration = |track| duration(self.conn, self.library, track);
        let (Some(from_duration), Some(to_duration)) = (duration(from)?, duration(to)?) else {
            return Err(Error::NotFound);
        };
        let found = self.found(from, places)?;
        let hid_to = self.hidden_at(to)?.is_some();
        let liked_id = liked::find(self.conn, self.user, self.library)?.map(|(id, _)| id);
        let likes = |w: &Self, track| match liked_id {
            Some(id) => holds(w.conn, w.library, id, track),
            None => Ok(false),
        };
        let (liked_from, liked_to) = (likes(self, from)?, likes(self, to)?);
        let mut done = Repointed::default();
        let mut holds_to = liked_to;
        for these in found.chunk_by(|a, b| a.place.playlist == b.place.playlist) {
            let durations = (from_duration, to_duration);
            holds_to |= self.move_items(these, to, durations, hid_to || holds_to, &mut done)?;
        }
        if liked_from && !likes(self, from)? {
            self.report(Effect::Liked { track: from, liked: false })?;
        }
        if holds_to && !liked_to {
            self.report(Effect::Liked { track: to, liked: true })?;
        }
        if let Places::All { replacement } = places {
            done.hide = self.move_hide(from, to, replacement && !hid_to && !holds_to)?;
        }
        Ok(done)
    }

    /// Points `these`, items of one playlist, at `to`, adding each to `done`, and moves the
    /// playlist on: its count and duration by the tracks' `(from, to)` durations, its artwork,
    /// its version. An item of Liked Songs is deleted instead when `drop_likes`, or once one has
    /// moved. Returns whether one moved.
    fn move_items(
        &mut self,
        these: &[Found],
        to: i64,
        (from_duration, to_duration): (i64, i64),
        mut drop_likes: bool,
        done: &mut Repointed,
    ) -> rusqlite::Result<bool> {
        let Some(&Found { place: Place { playlist, .. }, liked }) = these.first() else {
            return Ok(false);
        };
        let (mut moved, mut dropped) = (0_i64, 0_i64);
        for &Found { place, .. } in these {
            self.touch(Kind::PlaylistItem, playlist, place.key)?;
            if liked && drop_likes {
                self.conn
                    .prepare_cached(
                        "DELETE FROM playlist_items WHERE playlist_id = ?1 AND key = ?2",
                    )?
                    .execute(params![playlist, place.key])?;
                self.report(Effect::Item { playlist, key: place.key, kept: false })?;
                done.likes.push(Fate::Dropped(place));
                dropped += 1;
                continue;
            }
            self.conn
                .prepare_cached(
                    "UPDATE playlist_items SET track_id = ?3 WHERE playlist_id = ?1 AND key = ?2",
                )?
                .execute(params![playlist, place.key, to])?;
            self.report(Effect::Item { playlist, key: place.key, kept: true })?;
            done.items.push(place);
            if liked {
                done.likes.push(Fate::Moved(place));
                drop_likes = true;
            }
            moved += 1;
        }
        // Liked Songs has no artwork to follow: it is a heart clients draw.
        if !liked {
            self.artwork(playlist)?;
        }
        let change = moved
            .saturating_mul(to_duration.saturating_sub(from_duration))
            .saturating_sub(dropped.saturating_mul(from_duration));
        self.touch(Kind::Playlist, playlist, 0)?;
        self.conn
            .prepare_cached(
                "UPDATE playlists SET track_count = max(track_count - ?2, 0), \
                 duration_us = max(duration_us + ?3, 0), version = version + 1, \
                 modified_at = ?4 WHERE id = ?1",
            )?
            .execute(params![playlist, dropped, change, self.now])?;
        self.report(Effect::Playlist { id: playlist })?;
        Ok(liked && moved > 0)
    }

    /// The items of `from` that `places` names in the user's playlists in the library, by
    /// playlist and key, each once.
    fn found(&self, from: i64, places: Places) -> rusqlite::Result<Vec<Found>> {
        let row = |row: &rusqlite::Row| {
            Ok(Found {
                place: Place { playlist: row.get(0)?, key: row.get(1)?, added_at: row.get(2)? },
                liked: row.get(3)?,
            })
        };
        let mut found: Vec<Found> = match places {
            // Through `playlist_items_by_track`, so the work follows the source's items, not
            // the user's playlists.
            Places::All { .. } => self
                .conn
                .prepare_cached(
                    "SELECT i.playlist_id, i.key, i.added_at, p.kind = 'liked' \
                     FROM playlist_items i INDEXED BY playlist_items_by_track \
                     CROSS JOIN playlists p ON p.id = i.playlist_id \
                     WHERE i.library_id = ?1 AND i.track_id = ?2 \
                     AND p.user_id = ?3 AND p.library_id = ?1",
                )?
                .query_map(params![self.library, from, self.user], row)?
                .collect::<rusqlite::Result<_>>()?,
            Places::Only(items) => {
                let mut find = self.conn.prepare_cached(
                    "SELECT i.playlist_id, i.key, i.added_at, p.kind = 'liked' \
                     FROM playlist_items i CROSS JOIN playlists p ON p.id = i.playlist_id \
                     WHERE i.playlist_id = ?1 AND i.key = ?2 AND i.library_id = ?3 \
                     AND i.track_id = ?4 AND p.user_id = ?5 AND p.library_id = ?3",
                )?;
                let mut found = Vec::with_capacity(items.len());
                for &(playlist, key) in items {
                    let params = params![playlist, key, self.library, from, self.user];
                    found.extend(find.query_row(params, row).optional()?);
                }
                found
            }
        };
        found.sort_unstable_by_key(|f| (f.place.playlist, f.place.key));
        found.dedup_by_key(|f| (f.place.playlist, f.place.key));
        Ok(found)
    }

    /// When the user hid `track` in the library, if they did.
    fn hidden_at(&self, track: i64) -> rusqlite::Result<Option<i64>> {
        self.conn
            .prepare_cached(
                "SELECT hidden_at FROM hidden_tracks \
                 WHERE user_id = ?1 AND library_id = ?2 AND track_id = ?3",
            )?
            .query_row([self.user, self.library, track], |row| row.get(0))
            .optional()
    }

    /// Takes the user's hide off `from`, if they hid it, and gives it to `to` with its time when
    /// it `moves`.
    fn move_hide(
        &mut self,
        from: i64,
        to: i64,
        moves: bool,
    ) -> rusqlite::Result<Option<Fate<i64>>> {
        let Some(hidden_at) = self.hidden_at(from)? else { return Ok(None) };
        self.touch(Kind::HiddenTrack, from, 0)?;
        self.conn
            .prepare_cached(
                "DELETE FROM hidden_tracks WHERE user_id = ?1 AND library_id = ?2 AND track_id = ?3",
            )?
            .execute([self.user, self.library, from])?;
        self.report(Effect::Hidden { track: from, hidden: false })?;
        if !moves {
            return Ok(Some(Fate::Dropped(hidden_at)));
        }
        self.touch(Kind::HiddenTrack, to, 0)?;
        self.conn
            .prepare_cached(
                "INSERT INTO hidden_tracks (user_id, library_id, track_id, hidden_at) \
                 VALUES (?1, ?2, ?3, ?4)",
            )?
            .execute([self.user, self.library, to, hidden_at])?;
        self.report(Effect::Hidden { track: to, hidden: true })?;
        Ok(Some(Fate::Moved(hidden_at)))
    }
}

#[cfg(test)]
mod tests;
