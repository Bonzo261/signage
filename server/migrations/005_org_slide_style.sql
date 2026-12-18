-- Standaardopmaak voor alle dia's (achtergrond, kaders, enz.), in te stellen bij Huisstijl.
-- Dezelfde sleutels als de opmaakvelden van een dia; een dia kan per veld afwijken.
ALTER TABLE organizations ADD COLUMN slide_style jsonb NOT NULL DEFAULT '{}';
