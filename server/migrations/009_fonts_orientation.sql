-- Lettertypen bij Huisstijl: een meegeleverd lettertype of een eigen (geüpload) lettertype,
-- apart te kiezen voor koppen en voor gewone tekst.
ALTER TABLE organizations
  ADD COLUMN font_heading text NOT NULL DEFAULT 'inter',
  ADD COLUMN font_body text NOT NULL DEFAULT 'inter',
  ADD COLUMN font_regular_media_id uuid REFERENCES media(id) ON DELETE SET NULL,
  ADD COLUMN font_bold_media_id uuid REFERENCES media(id) ON DELETE SET NULL;

-- Staande schermen: de dia's worden 1080x1920 opgemaakt en gedraaid in een 1920x1080-clip gezet.
ALTER TABLE presentations
  ADD COLUMN orientation text NOT NULL DEFAULT 'liggend' CHECK (orientation IN ('liggend', 'staand-rechtsom', 'staand-linksom'));
