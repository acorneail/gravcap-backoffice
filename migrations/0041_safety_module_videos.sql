-- Persist every video on a module (Brew has two) so each slot can be replaced.
ALTER TABLE safety_modules ADD COLUMN videos_json TEXT;
