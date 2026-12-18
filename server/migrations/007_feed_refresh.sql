-- Wanneer de feed van een nieuwsdia voor het laatst is opgehaald (zie queueFeedRefresh in worker.ts).
ALTER TABLE slides ADD COLUMN data_refreshed_at timestamptz;
