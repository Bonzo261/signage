-- Afspeelrapport: hoe vaak elke dia per dag op elk scherm is getoond, zoals de speler het telt.
-- plays en ms zijn totalen van die dag; de speler meldt steeds het totaal tot nu toe.
CREATE TABLE slide_plays (
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- Geen verwijzing: het rapport blijft kloppen als de speler of de dia later wordt verwijderd.
  player_id uuid NOT NULL,
  slide_id uuid NOT NULL,
  day date NOT NULL,
  plays integer NOT NULL,
  ms bigint NOT NULL,
  PRIMARY KEY (org_id, day, slide_id, player_id)
);

-- Naam van elke dia, ook van verwijderde. Rijen met dezelfde shared_id zijn dezelfde dia (zie 025).
CREATE TABLE slide_names (
  slide_id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  shared_id uuid,
  label text NOT NULL
);
CREATE INDEX slide_names_org_idx ON slide_names (org_id);

INSERT INTO slide_names (slide_id, org_id, shared_id, label) SELECT id, org_id, shared_id, label FROM slides;

-- Een trigger, omdat dia's op veel plekken worden gemaakt (import, sjablonen, kopiëren, terugzetten).
CREATE FUNCTION remember_slide_name() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.slide_names (slide_id, org_id, shared_id, label) VALUES (NEW.id, NEW.org_id, NEW.shared_id, NEW.label)
  ON CONFLICT (slide_id) DO UPDATE SET shared_id = EXCLUDED.shared_id, label = EXCLUDED.label;
  RETURN NULL;
END $$;
CREATE TRIGGER slides_remember_name AFTER INSERT OR UPDATE OF label, shared_id ON slides
  FOR EACH ROW EXECUTE FUNCTION remember_slide_name();
