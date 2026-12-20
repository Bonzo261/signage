-- Deellinks: een presentatie bekijken in de browser zonder in te loggen (voor review),
-- met opmerkingen per dia die de redacteur of beheerder bij de presentatie ziet.
CREATE TABLE presentation_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  presentation_id uuid NOT NULL REFERENCES presentations(id) ON DELETE CASCADE,
  -- Het geheime deel van de link (/bekijk/<token>).
  token text NOT NULL UNIQUE,
  -- Voor wie de link is, alleen voor jezelf (bijv. "Directie").
  label text NOT NULL DEFAULT '',
  -- tv = de dia's die nu op de tv staan; alles = ook dia's die uit staan of nog niet aan de beurt zijn.
  scope text NOT NULL DEFAULT 'tv' CHECK (scope IN ('tv', 'alles')),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX presentation_shares_presentation ON presentation_shares (presentation_id);

CREATE TABLE share_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  presentation_id uuid NOT NULL REFERENCES presentations(id) ON DELETE CASCADE,
  share_id uuid REFERENCES presentation_shares(id) ON DELETE SET NULL,
  slide_id uuid REFERENCES slides(id) ON DELETE SET NULL,
  -- Naam van de dia op het moment van de opmerking (blijft staan als de dia weg is).
  slide_label text NOT NULL,
  author_name text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX share_comments_presentation ON share_comments (presentation_id, created_at);
