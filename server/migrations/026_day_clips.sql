-- Dia's die elke dag anders zijn (aftellen): per datum de clip, voor vandaag en de komende dagen.
-- {"2026-12-24": "<sha256>", ...}. Zo klopt de dia meteen om middernacht, ook op een speler zonder internet.
ALTER TABLE slides ADD COLUMN day_clips jsonb NOT NULL DEFAULT '{}';
