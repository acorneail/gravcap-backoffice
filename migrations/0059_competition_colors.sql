-- Stable chart colors per competitor. GravCap's brand forest (#1f3a2a) is reserved and never assigned here.
ALTER TABLE competitors ADD COLUMN chart_color TEXT NOT NULL DEFAULT '';
UPDATE competitors SET chart_color = '#c4a35a' WHERE id = 'homegrown';
UPDATE competitors SET chart_color = '#8a2b12' WHERE id = 'victorias';
UPDATE competitors SET chart_color = '#4a6a8a' WHERE id = 'sullivans';
UPDATE competitors SET chart_color = '#6b4300' WHERE id = 'casa-real';
UPDATE competitors SET chart_color = '#3d6b52' WHERE id = '24th-street';
UPDATE competitors SET chart_color = '#7a5a8a' WHERE id = 'oxford-tap';
