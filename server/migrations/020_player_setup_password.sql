-- Wachtwoord van de hotspot en de instelpagina, zoals de speler het zelf doorgeeft. Leesbaar bewaard:
-- een beheerder heeft het nodig als de speler geen wifi heeft. Alleen te zien bij Spelers en op de sticker.
ALTER TABLE players ADD COLUMN setup_password text;
