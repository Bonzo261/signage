-- Pincode van het instellingenscherm van de Android-speler. De server maakt hem en stuurt hem mee in het
-- manifest. Leesbaar bewaard: de beheerder zoekt hem op bij Spelers als hij bij het apparaat staat.
ALTER TABLE players ADD COLUMN settings_pin text CHECK (settings_pin ~ '^[0-9]{4}$');
