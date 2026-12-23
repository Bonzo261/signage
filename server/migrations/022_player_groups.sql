-- Spelers groeperen, bijvoorbeeld per locatie. Een speler zit in hoogstens één groep;
-- verdwijnt de groep, dan blijven de spelers gekoppeld en staan ze weer los.
CREATE TABLE player_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX player_groups_name ON player_groups (org_id, lower(name));

ALTER TABLE players ADD COLUMN group_id uuid REFERENCES player_groups(id) ON DELETE SET NULL;
CREATE INDEX players_group_idx ON players (group_id);
