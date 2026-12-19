-- Menukaart: één prijslijst per organisatie, die alle menudia's (sjabloon "menu") gebruiken.
-- Verandert er iets, dan maakt de server de menudia's van die organisatie opnieuw.
CREATE TABLE menu_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  -- Korte regel onder de naam, bijvoorbeeld "Alle broodjes ook als menu met friet en drinken".
  note text NOT NULL DEFAULT '',
  -- Koppen boven de prijzen als een product meerdere prijzen heeft, bijvoorbeeld {Klein,Groot}.
  price_labels text[] NOT NULL DEFAULT '{}',
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX menu_categories_org_idx ON menu_categories (org_id, position);

CREATE TABLE menu_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  category_id uuid NOT NULL REFERENCES menu_categories(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  -- Prijzen in centen; meerdere bij maten (klein/groot). Leeg = geen prijs tonen.
  prices integer[] NOT NULL DEFAULT '{}',
  -- Kort label naast de naam, bijvoorbeeld "Nieuw", "Vega" of "Pittig".
  badge text NOT NULL DEFAULT '',
  sold_out boolean NOT NULL DEFAULT false,
  -- Verborgen producten staan niet op de schermen, maar blijven bewaard (bijvoorbeeld seizoensproducten).
  hidden boolean NOT NULL DEFAULT false,
  position integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX menu_items_category_idx ON menu_items (category_id, position);
CREATE INDEX menu_items_org_idx ON menu_items (org_id);
