CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  brand_primary text NOT NULL DEFAULT '#0b5fa5',
  brand_accent text NOT NULL DEFAULT '#f5b301',
  logo_media_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'admin' CHECK (role IN ('admin', 'editor')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  filename text NOT NULL,
  stored_name text NOT NULL,
  mime text NOT NULL,
  sha256 text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE organizations
  ADD CONSTRAINT organizations_logo_fk FOREIGN KEY (logo_media_id) REFERENCES media(id) ON DELETE SET NULL;

CREATE TABLE presentations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  default_duration_s integer NOT NULL DEFAULT 10 CHECK (default_duration_s BETWEEN 3 AND 600),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE slides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  presentation_id uuid NOT NULL REFERENCES presentations(id) ON DELETE CASCADE,
  position integer NOT NULL,
  label text NOT NULL,
  template text NOT NULL,
  fields jsonb NOT NULL DEFAULT '{}',
  enabled boolean NOT NULL DEFAULT true,
  show_from date,
  show_until date,
  duration_s integer CHECK (duration_s IS NULL OR duration_s BETWEEN 3 AND 600),
  render_status text NOT NULL DEFAULT 'pending' CHECK (render_status IN ('pending', 'rendering', 'done', 'error')),
  render_error text,
  render_hash text,
  clip_sha text,
  clip_duration_ms integer,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX slides_presentation_idx ON slides (presentation_id, position);
CREATE INDEX slides_render_idx ON slides (render_status) WHERE render_status IN ('pending', 'rendering');

CREATE TABLE players (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid REFERENCES organizations(id) ON DELETE CASCADE,
  secret_hash text NOT NULL UNIQUE,
  pairing_code text UNIQUE,
  pairing_expires_at timestamptz,
  name text,
  presentation_id uuid REFERENCES presentations(id) ON DELETE SET NULL,
  clock_enabled boolean NOT NULL DEFAULT false,
  clock_position text NOT NULL DEFAULT 'top-right' CHECK (clock_position IN ('top-left', 'top-right', 'bottom-left', 'bottom-right')),
  -- {"on": "07:00", "off": "21:30", "days": [1,2,3,4,5,6,7]}; NULL = tv altijd aan
  schedule jsonb,
  agent_version text,
  last_seen_at timestamptz,
  last_ip text,
  claimed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX players_org_idx ON players (org_id);
