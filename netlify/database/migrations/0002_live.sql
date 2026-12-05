-- Live-race accounting: one row per live race started from the public page. The caps and the kill switch live in the
-- `budget` row (0001), so they change in the database without a deploy. The visitor's address is never stored: only a
-- salted hash that is used to count races per connection per UTC day.
CREATE TABLE IF NOT EXISTS live_log (
  id           SERIAL PRIMARY KEY,
  day          DATE NOT NULL DEFAULT ((now() AT TIME ZONE 'utc')::date),
  ip_hash      TEXT NOT NULL,
  site_slug    TEXT NOT NULL,
  task_id      TEXT NOT NULL,
  reserved_usd NUMERIC(12, 8) NOT NULL,
  race_id      TEXT,
  est_usd      NUMERIC(12, 8),
  at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS live_log_day_idx ON live_log (day, ip_hash);
ALTER TABLE budget ADD COLUMN IF NOT EXISTS note TEXT;
ALTER TABLE budget ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
