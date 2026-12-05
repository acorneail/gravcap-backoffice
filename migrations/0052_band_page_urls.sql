-- Recurring Events: official public page for competitor performers in the Band category only.
-- Facebook is preferred; otherwise the act's own website or Bandcamp. Blank means none was confirmed.
ALTER TABLE community_competitor_bands ADD COLUMN page_url TEXT NOT NULL DEFAULT '';
UPDATE community_competitor_bands SET page_url = 'https://www.facebook.com/keynotesisters' WHERE id = 'keynote-sisters';
UPDATE community_competitor_bands SET page_url = 'https://www.leavinglifted.com/' WHERE id = 'leaving-lifted';
UPDATE community_competitor_bands SET page_url = 'https://onetontrolley.com/' WHERE id = 'one-ton-trolley';
UPDATE community_competitor_bands SET page_url = 'https://www.facebook.com/goodmorningbedlam/' WHERE id = 'good-morning-bedlam';
UPDATE community_competitor_bands SET page_url = 'https://thefrenchtownplayboys.bandcamp.com/' WHERE id = 'frenchtown-playboys';
UPDATE community_competitor_bands SET page_url = 'https://www.facebook.com/WeekendComeback/' WHERE id = 'weekend-comeback-unplugged';
