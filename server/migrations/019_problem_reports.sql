-- Storing melden via de QR-code op de sticker van een speler (/storing/<code>).
ALTER TABLE players
  -- Code in de QR; wordt gemaakt als de sticker voor het eerst wordt geopend.
  ADD COLUMN report_code text UNIQUE;

CREATE TABLE problem_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Leeg bij een melding via de algemene pagina (/storing), zonder bekende speler.
  org_id uuid REFERENCES organizations(id) ON DELETE CASCADE,
  player_id uuid REFERENCES players(id) ON DELETE SET NULL,
  -- Naam van het scherm bij het melden (blijft staan als de speler weg is), of wat de melder invulde.
  screen text NOT NULL,
  kind text NOT NULL,
  body text NOT NULL DEFAULT '',
  reporter_name text NOT NULL,
  reporter_contact text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX problem_reports_org ON problem_reports (org_id, created_at);
