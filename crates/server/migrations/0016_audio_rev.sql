-- A revision of each track's audio, which a device compares with the one it downloaded
-- (design/scanning.md §12, requirements/offline.md §9).

-- A SHA-256 of what the analysis measured: the frames decoded, the integrated loudness and the
-- true peak. NULL until an analysis measured something, and kept when a scan finds the file
-- changed, so the analysis that follows can tell a retag from replaced audio
ALTER TABLE tracks ADD COLUMN audio_hash BLOB;
-- Raised by one when the audio is shown, or must be assumed, to have been replaced
ALTER TABLE tracks ADD COLUMN audio_rev INTEGER NOT NULL DEFAULT 0;
