-- Opdrachten op afstand: één openstaande opdracht per speler (een nieuwe vervangt de vorige).
-- {"id": "...", "type": "restart|reboot|clear-cache|tv-on|tv-off|screenshot", "at": "..."}
ALTER TABLE players
  ADD COLUMN command jsonb,
  -- Wat de speler terugmeldde over de laatste opdracht: {"id", "type", "ok", "message", "at"}.
  ADD COLUMN command_result jsonb,
  ADD COLUMN screenshot_at timestamptz,
  -- Wanneer de mail "scherm offline" is verstuurd; weer NULL zodra hij terug online is.
  ADD COLUMN offline_alert_at timestamptz;

-- Mail bij een scherm dat offline gaat.
ALTER TABLE organizations
  ADD COLUMN alert_emails text NOT NULL DEFAULT '',
  ADD COLUMN alert_after_min integer NOT NULL DEFAULT 15 CHECK (alert_after_min BETWEEN 5 AND 1440);

-- API-sleutels waarmee andere systemen (kassa, alarm, planning) een spoedmelding starten.
CREATE TABLE api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  -- Eerste tekens van de sleutel, om hem in de lijst te herkennen.
  prefix text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX api_keys_org_idx ON api_keys (org_id);
