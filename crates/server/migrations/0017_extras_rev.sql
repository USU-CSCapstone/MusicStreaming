-- A revision of each track's lyrics and waveform, which a device compares with the one it
-- downloaded (design/database.md §8, requirements/offline.md §9).

-- Raised by one when what `getLyrics` or `getWaveform` answers for the track changes: lyrics
-- stored, changed or removed, or a waveform stored, changed or removed
ALTER TABLE tracks ADD COLUMN extras_rev INTEGER NOT NULL DEFAULT 0;
