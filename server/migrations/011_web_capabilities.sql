-- Wat een speler kan: 'video' (elke speler) en 'web' (live webpagina's tonen, bijv. een Pi 5
-- of mini-pc met browser). De speler meldt dit bij elk manifest.
ALTER TABLE players ADD COLUMN capabilities text[] NOT NULL DEFAULT '{video}';

-- De clip van een webpagina-dia is alleen een plaatshouder (de server kon geen momentopname
-- maken). Spelers zonder browser slaan zo'n dia over.
ALTER TABLE slides ADD COLUMN clip_placeholder boolean NOT NULL DEFAULT false;
