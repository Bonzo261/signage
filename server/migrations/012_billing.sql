-- Facturatie. Per speler per dag één regel als hij zich meldde, zodat het platform kan tellen hoeveel
-- schermen een organisatie per maand gebruikte. De regel blijft staan als de speler wordt verwijderd.
CREATE TABLE player_usage_days (
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  player_id uuid NOT NULL,
  day date NOT NULL,
  player_name text,
  PRIMARY KEY (org_id, player_id, day)
);
CREATE INDEX player_usage_days_day_idx ON player_usage_days (day);

-- Wat al bekend is: de laatste dag dat elke gekoppelde speler zich meldde.
INSERT INTO player_usage_days (org_id, player_id, day, player_name)
SELECT org_id, id, (last_seen_at AT TIME ZONE 'Europe/Amsterdam')::date, name
  FROM players WHERE org_id IS NOT NULL AND last_seen_at IS NOT NULL
ON CONFLICT DO NOTHING;

-- Prijsafspraak en factuurgegevens per organisatie. NULL-prijs = de standaardprijs van het platform.
ALTER TABLE organizations
  ADD COLUMN price_per_screen_cents integer CHECK (price_per_screen_cents IS NULL OR price_per_screen_cents >= 0),
  ADD COLUMN monthly_fee_cents integer NOT NULL DEFAULT 0 CHECK (monthly_fee_cents >= 0),
  ADD COLUMN price_note text NOT NULL DEFAULT '',
  ADD COLUMN billing_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN billing_name text NOT NULL DEFAULT '',
  ADD COLUMN billing_address text NOT NULL DEFAULT '',
  ADD COLUMN billing_email text NOT NULL DEFAULT '',
  ADD COLUMN billing_vat_number text NOT NULL DEFAULT '',
  ADD COLUMN billing_reference text NOT NULL DEFAULT '';

-- Facturen. Klant, afzender en regels worden bij het aanmaken vastgelegd, zodat een factuur
-- niet verandert als later de prijs of het adres wijzigt. Een organisatie verwijderen laat de
-- factuur staan (bewaarplicht).
CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid REFERENCES organizations(id) ON DELETE SET NULL,
  number text NOT NULL UNIQUE,
  seq integer NOT NULL,
  year integer NOT NULL,
  period date NOT NULL,
  issued_on date NOT NULL,
  due_on date NOT NULL,
  customer jsonb NOT NULL,
  seller jsonb NOT NULL,
  lines jsonb NOT NULL,
  subtotal_cents integer NOT NULL,
  vat_rate numeric(5,2) NOT NULL,
  vat_cents integer NOT NULL,
  total_cents integer NOT NULL,
  sent_at timestamptz,
  sent_to text,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (year, seq)
);
CREATE UNIQUE INDEX invoices_org_period_idx ON invoices (org_id, period);
