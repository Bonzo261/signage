-- Instellingen voor het hele platform (bijv. of nieuwe organisaties zich zelf mogen aanmelden).
CREATE TABLE platform_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Spoedmelding: zolang dit gezet is, tonen alle schermen met deze presentatie alleen die dia.
ALTER TABLE presentations
  ADD COLUMN urgent_slide_id uuid REFERENCES slides(id) ON DELETE SET NULL,
  ADD COLUMN urgent_until timestamptz;

-- Voor "laatst ingelogd" in platformbeheer.
ALTER TABLE sessions ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
