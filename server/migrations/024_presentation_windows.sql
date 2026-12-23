-- Dagplanning: op vaste tijden een andere presentatie op een scherm of op een groep schermen.
-- Buiten deze tijdvakken geldt players.presentation_id. Een tijdvak van het scherm zelf gaat voor
-- dat van zijn groep. Een vak over middernacht hoort bij de dag waarop het begint; gelijke tijden
-- betekenen de hele dag (zelfde regels als players.schedule).
CREATE TABLE presentation_windows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  player_id uuid REFERENCES players(id) ON DELETE CASCADE,
  group_id uuid REFERENCES player_groups(id) ON DELETE CASCADE,
  presentation_id uuid NOT NULL REFERENCES presentations(id) ON DELETE CASCADE,
  -- 1 = maandag … 7 = zondag
  days smallint[] NOT NULL CHECK (cardinality(days) > 0 AND days <@ ARRAY[1,2,3,4,5,6,7]::smallint[]),
  time_from text NOT NULL CHECK (time_from ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  time_until text NOT NULL CHECK (time_until ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(player_id, group_id) = 1)
);
CREATE INDEX presentation_windows_org_idx ON presentation_windows (org_id);
CREATE INDEX presentation_windows_presentation_idx ON presentation_windows (presentation_id);
