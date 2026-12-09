//! Stages 2 to 5 on one file (`design/scanning.md` §2).

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use jewelcase_core::{name_key, sort_key};

use super::ScanContext;
use super::bind::moved_from;
use super::files::Files;
use crate::audio_key::{AUDIO_KEY_VERSION, AudioKey};
use crate::discover::{Candidate, Directory};
use crate::identity::{self, Identity};
use crate::problems::{self, Problem};
use crate::scope::Scope;
use crate::sidecar::{SidecarResolver, Sidecars};
use crate::store::{Batch, IndexedFile, Rekey, StoreError, TagsReread};
use crate::tag_set::TagSet;
use crate::tags::{self, TagTypes};
use crate::track::{Artwork, ArtworkSource, SortKeys, TrackId, TrackRecord, filename_title};

/// Per-file result of the pipeline (`design/scanning.md` §2). `Added`, `Updated` and `Moved` carry
/// the record of a file read: one the index holds no track for, one it holds at the file's path,
/// or one whose file was elsewhere and is gone from there, which the record names with the file's
/// new root and path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileOutcome {
    /// A file the index holds as it is, which the scan has nothing to write for.
    Unchanged,
    /// A missing track whose file is back with the size, mtime and sidecar stamp the index holds.
    Returned {
        track_id: TrackId,
    },
    Added(Box<TrackRecord>),
    Updated(Box<TrackRecord>),
    Moved(Box<TrackRecord>),
    /// An unchanged file whose track was read with an older generation of tag types, read again
    /// for its tags alone.
    /// With the key made again in the same visit, when the track's was by an older recipe.
    Reread(TagsReread, Option<Rekey>),
    /// An unchanged file whose track holds a key by an older recipe, or none, read for its key
    /// alone.
    Rekeyed(Rekey),
    /// A file that could not be read. A track the index holds for it stays as it is.
    Problem(Problem),
}

/// What a file's visit needs from the scan around it: its context, the scope it walks, the tag
/// types it reads, the tracks it has moved so far, and the batch it has not yet flushed.
pub(super) struct Visit<'a> {
    pub ctx: &'a ScanContext<'a>,
    pub scope: &'a Scope,
    pub types: &'a TagTypes,
    pub moved: &'a HashMap<TrackId, PathBuf>,
    pub pending: &'a Batch,
}

impl Visit<'_> {
    /// Whether this scan has bound track `id` to a file already, so no other file may take it
    /// (`design/identity.md` §1): moved it, or written it, updated or returned, in the batch in
    /// hand. A track updated or returned in a batch already flushed needs no mark: the store holds
    /// it as the file it was bound to has it, its key with it, so it is never gone, and the same
    /// holds for a file the scan found unchanged. So what the scan keeps for this grows with its
    /// moves alone, not with every file it changes.
    pub fn taken(&self, id: TrackId) -> bool {
        self.moved.contains_key(&id)
            || self.pending.returned.contains(&id)
            || self.pending.upserts.iter().any(|record| record.id == Some(id))
    }

    /// Whether the batch in hand marks track `id` missing. Only reconcile marks, and only a track
    /// whose file, or a folder above it, a whole listing under a root that answers lacks, so the
    /// store holds the track missing once the batch is flushed (`design/identity.md` §1). Costs a
    /// pass over the marks in hand, no more than a batch holds.
    pub fn marked(&self, id: TrackId) -> bool {
        self.pending.missing.contains(&id)
    }
}

/// Runs `candidate`, one of `dir`'s files, through stages 2 to 5 on `visit`, given what the index
/// holds at its path, `indexed`: what the scan does with it. Fails only when the store does, asked
/// which tracks hold the file's audio key.
pub(super) fn process_file(
    visit: &Visit<'_>,
    dir: &Directory,
    candidate: &Candidate,
    indexed: Option<IndexedFile>,
    sidecars: &mut SidecarResolver,
    resolved: &mut Option<Sidecars>,
) -> Result<FileOutcome, StoreError> {
    let (types, files) = (visit.types, visit.ctx.files);
    // Stage 2: skip. Path, size, mtime and sidecar stamp unchanged means done without opening
    // the file or any sidecar. This check carries the incremental budget. A file read before the
    // newest tag type was added is opened for its tags alone; one coming back from missing is
    // left to the next scan, which finds it present.
    let stamped = sidecars.stamp(&dir.path, &candidate.path, &dir.files);
    if let Some(ix) = &indexed
        && ix.size == candidate.size
        && ix.mtime_ms == candidate.mtime_ms
        && ix.sidecar_stamp == stamped.stamp
    {
        return Ok(if ix.missing {
            FileOutcome::Returned { track_id: ix.track_id }
        } else if ix.tags_generation < types.generation() {
            // The key is made in the same visit, once the tags read, so a failure of its own
            // never hides the reread's problem.
            match tags::read(&candidate.path, types) {
                Ok(read) => FileOutcome::Reread(
                    TagsReread {
                        track_id: ix.track_id,
                        tag_values: read.tags.tag_values,
                        tags_generation: types.generation(),
                    },
                    rekey(files, ix, &candidate.path),
                ),
                Err(e) => FileOutcome::Problem(problems::from_read_error(&candidate.path, &e)),
            }
        } else if ix.audio_key_version < AUDIO_KEY_VERSION {
            rekey(files, ix, &candidate.path).map_or(FileOutcome::Unchanged, FileOutcome::Rekeyed)
        } else {
            FileOutcome::Unchanged
        });
    }

    // Stage 3: read headers. A known file that cannot be read keeps its track, as a problem.
    let read = match tags::read(&candidate.path, types) {
        Ok(r) => r,
        Err(e) => {
            let problem = problems::from_read_error(&candidate.path, &e);
            return Ok(FileOutcome::Problem(problem));
        }
    };

    // The audio key, from the same file the tags came from. A file that gives none, or cannot be
    // read for one, is bound by path alone, so it never fails the read.
    let (key, key_version) = key_of(files, &candidate.path);

    // Stage 5: sidecars, once per directory. Embedded art wins over a
    // sidecar; sidecar lyrics apply only when the file has none.
    let side = resolved.get_or_insert_with(|| sidecars.resolve(&dir.path)).clone();
    let artwork = match read.embedded_art {
        Some(info) => Some(Artwork { source: ArtworkSource::Embedded, info }),
        None => {
            side.cover.map(|c| Artwork { source: ArtworkSource::Sidecar(c.path), info: c.info })
        }
    };
    let lyrics_sidecar = if read.tags.lyrics.is_none() { stamped.read_lyrics() } else { None };

    let title = read.tags.title.clone().unwrap_or_else(|| filename_title(&candidate.path));
    let (artist, album_artist) = artist_sort_keys(&read.tags);
    let sort = SortKeys {
        title: sort_key(&title, read.tags.title_sort.as_deref()),
        artist,
        album_artist,
        album: sort_key(read.tags.album.as_deref().unwrap_or(""), read.tags.album_sort.as_deref()),
    };

    let record = TrackRecord {
        id: None,
        root: visit.scope.root.clone(),
        path: candidate.path.clone(),
        size: candidate.size,
        mtime_ms: candidate.mtime_ms,
        tags: read.tags,
        properties: read.properties,
        artwork,
        artist_image: side.artist_image,
        artist_biography: side.biography,
        lyrics_sidecar,
        sidecar_stamp: stamped.stamp,
        sort,
        tags_generation: types.generation(),
        audio_key: key,
        audio_key_version: key_version,
    };

    // Stage 4: identify, by the audio key first and the path second (`design/identity.md` §1),
    // once the record is made, whose tags and path break a tie between tracks it may have moved
    // from.
    let gone = moved_from(visit, dir, &record, indexed.as_ref())?;
    Ok(match identity::identify(indexed.as_ref(), key, &gone) {
        Identity::New => FileOutcome::Added(Box::new(record)),
        Identity::Updated { track_id } => {
            FileOutcome::Updated(Box::new(TrackRecord { id: Some(track_id), ..record }))
        }
        Identity::Moved { track_id } => {
            FileOutcome::Moved(Box::new(TrackRecord { id: Some(track_id), ..record }))
        }
    })
}

/// The audio key of the file at `path` and the recipe version to store with it: the current one,
/// even for a file that has no key, so it is not read again for one at every scan; but 0 when
/// the file could not be read, so the next scan tries again. Read through `files`. A read failure
/// is logged by its kind alone, which names no host path.
fn key_of(files: &dyn Files, path: &Path) -> (Option<AudioKey>, u32) {
    match files.audio_key(path) {
        Ok(key) => (key, AUDIO_KEY_VERSION),
        Err(e) => {
            tracing::warn!(kind = ?e.kind(), "a file's audio key could not be read");
            (None, 0)
        }
    }
}

/// What to write for an unchanged file whose stored key is by an older recipe than the current
/// one, if anything: its key alone, read without its tags or sidecars. `None` when the key is
/// current, or when the file cannot be read for one and the track already has version 0 and no
/// key, so nothing is written over the same row at every scan. Otherwise a file that cannot be
/// read has its key cleared and its version set to 0, so the next scan tries again.
fn rekey(files: &dyn Files, ix: &IndexedFile, path: &Path) -> Option<Rekey> {
    if ix.audio_key_version >= AUDIO_KEY_VERSION {
        return None;
    }
    let (audio_key, audio_key_version) = key_of(files, path);
    if audio_key_version == 0 && ix.audio_key.is_none() && ix.audio_key_version == 0 {
        return None;
    }
    Some(Rekey { track_id: ix.track_id, audio_key, audio_key_version })
}

/// The sort keys the file's first artist and first album artist vote for their artists' sort
/// keys with. A file votes at most once for an artist: where its first album artist is its first
/// artist, as it always is when the album artist falls back to the primary artist, the one vote
/// is as artist, with `ARTISTSORT` else `ALBUMARTISTSORT`. Otherwise the artist votes with
/// `ARTISTSORT` and the album artist with `ALBUMARTISTSORT`. An album artist that doesn't vote,
/// for want of a tag or being the same artist, or the unknown artist, gets the empty key, which
/// casts no vote, so only a tag can outvote an artist's own.
fn artist_sort_keys(tags: &TagSet) -> (String, String) {
    let first = tags.artists.first().map_or("", String::as_str);
    let (own, album_tag) = (tags.artist_sort.as_deref(), tags.album_artist_sort.as_deref());
    match tags.album_artists_or_primary().first().map(String::as_str) {
        Some(name) if name_key(name) == name_key(first) => {
            (sort_key(first, own.or(album_tag)), String::new())
        }
        Some(name) => {
            (sort_key(first, own), album_tag.map_or_else(String::new, |t| sort_key(name, Some(t))))
        }
        None => (sort_key(first, own), String::new()),
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::key_of;
    use crate::scan::files::Disk;

    /// A file that cannot be opened for its key is stored at version 0, so it is tried again.
    #[test]
    fn a_key_read_error_stores_version_zero() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(key_of(&Disk, &dir.path().join("gone.flac")), (None, 0));
        // A file the key has no recipe for is at the current version, so it is not reread.
        let file = dir.path().join("plain.flac");
        std::fs::write(&file, b"not audio").unwrap();
        assert_eq!(key_of(&Disk, Path::new(&file)), (None, crate::AUDIO_KEY_VERSION));
    }
}
