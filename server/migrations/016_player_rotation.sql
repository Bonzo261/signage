-- Stand van het apparaat per speler (Android-speler): automatisch volgens de standsensor,
-- vast liggend, of liggend op z'n kop (180 graden gedraaid).
ALTER TABLE players ADD COLUMN rotation text NOT NULL DEFAULT 'auto'
  CHECK (rotation IN ('auto', 'normaal', 'omgekeerd'));
