-- Eén dia in meerdere presentaties: elke presentatie houdt zijn eigen rij (met plek, aan/uit en
-- clip, want stand, overgang en standaardduur verschillen per presentatie). Rijen met dezelfde
-- shared_id zijn dezelfde dia: de inhoud en de planning worden samen opgeslagen.
-- Bestaande dia's houden NULL en veranderen dus niet.
ALTER TABLE slides ADD COLUMN shared_id uuid;
-- Een dia staat hooguit één keer in dezelfde presentatie.
CREATE UNIQUE INDEX slides_shared_idx ON slides (shared_id, presentation_id) WHERE shared_id IS NOT NULL;
