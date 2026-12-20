-- Klok per presentatie instellen (aan/uit en plek), en per dia kunnen verbergen.
-- Tot nu toe stond de klok alleen bij de speler; die instelling nemen we over.
ALTER TABLE presentations ADD COLUMN clock_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE presentations ADD COLUMN clock_position text NOT NULL DEFAULT 'footer'
  CHECK (clock_position IN ('top-left', 'top-right', 'bottom-left', 'bottom-right', 'footer'));
ALTER TABLE slides ADD COLUMN show_clock boolean NOT NULL DEFAULT true;

-- Toonde een speler met deze presentatie de klok, dan staat hij voortaan aan bij de presentatie,
-- op de plek van die speler (bij verschil: de speler die het laatst online was).
UPDATE presentations p SET clock_enabled = true, clock_position = src.clock_position
  FROM (SELECT DISTINCT ON (presentation_id) presentation_id, clock_position
          FROM players WHERE clock_enabled AND presentation_id IS NOT NULL
         ORDER BY presentation_id, last_seen_at DESC NULLS LAST) src
 WHERE p.id = src.presentation_id;

-- players.clock_enabled betekent voortaan: dit scherm toont de klok zoals de presentatie het zegt
-- (false = nooit op dit scherm). Een speler die nu geen klok toont en een presentatie zonder
-- klok heeft, volgt voortaan de presentatie; een speler met klok uit naast een speler met klok
-- aan op dezelfde presentatie houdt hem uit. players.clock_position wordt niet meer gebruikt.
UPDATE players pl SET clock_enabled = true
 WHERE NOT clock_enabled
   AND NOT EXISTS (SELECT 1 FROM presentations p WHERE p.id = pl.presentation_id AND p.clock_enabled);
ALTER TABLE players ALTER COLUMN clock_enabled SET DEFAULT true;
