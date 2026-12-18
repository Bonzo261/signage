-- Eén gebruiker kan bij meerdere organisaties horen, met per organisatie een eigen rol.
CREATE TABLE memberships (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'editor' CHECK (role IN ('admin', 'editor')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, org_id)
);
CREATE INDEX memberships_org_idx ON memberships (org_id);
INSERT INTO memberships (user_id, org_id, role, created_at) SELECT id, org_id, role, created_at FROM users;

-- Met welke organisatie een sessie nu werkt (de bedrijfskiezer bovenin).
ALTER TABLE sessions ADD COLUMN org_id uuid REFERENCES organizations(id) ON DELETE SET NULL;
UPDATE sessions s SET org_id = u.org_id FROM users u WHERE u.id = s.user_id;

-- Organisatie en rol staan voortaan alleen in memberships.
ALTER TABLE users DROP COLUMN org_id, DROP COLUMN role;
