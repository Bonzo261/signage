-- Klok in de blauwe balk onderin de dia's ("footer"); bij een dia zonder balk staat hij rechtsonder.
ALTER TABLE players DROP CONSTRAINT IF EXISTS players_clock_position_check;
ALTER TABLE players ADD CONSTRAINT players_clock_position_check
  CHECK (clock_position IN ('top-left', 'top-right', 'bottom-left', 'bottom-right', 'footer'));
-- Op verzoek: de klok staat voortaan standaard in de balk, ook bij bestaande spelers.
ALTER TABLE players ALTER COLUMN clock_position SET DEFAULT 'footer';
UPDATE players SET clock_position = 'footer';
