-- Overgang tussen dia's per presentatie: 'fade' (via zwart, zoals tot nu toe) of 'direct' (geen fade).
ALTER TABLE presentations ADD COLUMN transition text NOT NULL DEFAULT 'fade'
  CHECK (transition IN ('fade', 'direct'));
