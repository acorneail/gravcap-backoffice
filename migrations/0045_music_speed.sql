-- Song speed (Slow, Moderate, Upbeat). Chosen on upload or in the catalog; existing songs default to Moderate.
ALTER TABLE music_tracks ADD COLUMN speed TEXT NOT NULL DEFAULT 'moderate';
UPDATE music_tracks SET speed = 'moderate' WHERE speed IS NULL OR trim(speed) = '';
