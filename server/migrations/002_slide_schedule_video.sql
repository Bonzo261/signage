-- Planning per dia: alleen op bepaalde weekdagen (1 = maandag) en/of tussen bepaalde tijden.
ALTER TABLE slides
  ADD COLUMN show_days smallint[] CHECK (show_days IS NULL OR show_days <@ ARRAY[1,2,3,4,5,6,7]::smallint[]),
  ADD COLUMN show_time_from text CHECK (show_time_from IS NULL OR show_time_from ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  ADD COLUMN show_time_until text CHECK (show_time_until IS NULL OR show_time_until ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

-- Video's als media: lengte in milliseconden (NULL voor afbeeldingen).
ALTER TABLE media ADD COLUMN duration_ms integer;
