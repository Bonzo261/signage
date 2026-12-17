-- Wat de speler het laatst meldde: huidige clip, tv aan/uit, adressen, enz.
ALTER TABLE players
  ADD COLUMN status jsonb,
  ADD COLUMN status_at timestamptz;
