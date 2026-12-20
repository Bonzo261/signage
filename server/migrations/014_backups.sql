-- Backups van het hele platform (database + mediabestanden). Elke poging krijgt een regel, zodat
-- Platformbeheer > Backups laat zien wanneer de laatste backup lukte en waar hij staat.
CREATE TABLE backups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 'auto' = volgens het schema, 'handmatig' = met de knop "Nu een backup maken".
  trigger text NOT NULL CHECK (trigger IN ('auto', 'handmatig')),
  status text NOT NULL DEFAULT 'wachtrij' CHECK (status IN ('wachtrij', 'bezig', 'klaar', 'mislukt')),
  requested_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  file_name text,
  size_bytes bigint,
  -- Waar hij naartoe ging, leesbaar, bijvoorbeeld "S3: mijn-bucket/dialoop".
  target text,
  encrypted boolean NOT NULL DEFAULT false,
  error text
);
CREATE INDEX backups_created_idx ON backups (created_at DESC);
