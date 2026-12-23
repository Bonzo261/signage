-- Gekoppeld Instagram-account per organisatie, voor de Instagram-dia (zie src/instagram.ts).
-- De toegangscode is 60 dagen geldig; de worker verlengt hem steeds.
CREATE TABLE instagram_accounts (
  org_id        uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  -- Id van het Instagram-account, en het id waarmee Meta het account binnen onze app kent.
  ig_user_id    text NOT NULL,
  app_user_id   text NOT NULL,
  username      text NOT NULL,
  access_token  text NOT NULL,
  expires_at    timestamptz NOT NULL,
  -- Laatste gelukte verlenging en laatste poging.
  renewed_at    timestamptz NOT NULL DEFAULT now(),
  checked_at    timestamptz NOT NULL DEFAULT now(),
  error         text,
  connected_at  timestamptz NOT NULL DEFAULT now()
);
