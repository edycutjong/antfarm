-- Ant Farm schema: the crawl graph the ants search, and every race step for replay.

CREATE TABLE sites (
  id          SERIAL PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,           -- e.g. 'acme', 'acme+llms' (a fix copy), 'docs.netlify.com'
  root_url    TEXT NOT NULL,
  parent_id   INTEGER REFERENCES sites(id),   -- set on fix copies
  crawled_at  TIMESTAMPTZ,
  page_count  INTEGER NOT NULL DEFAULT 0,
  robots_ok   BOOLEAN,
  llms_txt    BOOLEAN NOT NULL DEFAULT FALSE,
  crawl_note  TEXT
);

CREATE TABLE pages (
  id          SERIAL PRIMARY KEY,
  site_id     INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  url         TEXT NOT NULL,
  path        TEXT NOT NULL,
  title       TEXT NOT NULL DEFAULT '',
  status      INTEGER NOT NULL DEFAULT 200,
  text_nojs   TEXT NOT NULL DEFAULT '',        -- what a plain-HTTP agent sees; the ants read this
  text_js     TEXT,                            -- text after a headless JS render (used to build fixes such as .md twins)
  words_nojs  INTEGER NOT NULL DEFAULT 0,
  words_js    INTEGER,                         -- from a headless render, when measured
  has_md_twin BOOLEAN NOT NULL DEFAULT FALSE,
  orphan      BOOLEAN NOT NULL DEFAULT FALSE,  -- no inbound link from any crawled page
  tsv         TSVECTOR GENERATED ALWAYS AS (
                setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
                setweight(to_tsvector('english', coalesce(text_nojs, '')), 'B')) STORED,
  UNIQUE (site_id, url)
);
CREATE INDEX pages_tsv_idx ON pages USING GIN (tsv);

CREATE TABLE edges (
  site_id  INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  src_id   INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  dst_url  TEXT NOT NULL,
  dst_id   INTEGER REFERENCES pages(id) ON DELETE CASCADE,  -- NULL = dead or external link
  anchor   TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (src_id, dst_url)
);

CREATE TABLE tasks (
  id         TEXT PRIMARY KEY,
  site_slug  TEXT NOT NULL,
  prompt     TEXT NOT NULL,
  gold_urls  TEXT[] NOT NULL,
  gold_facts TEXT[] NOT NULL
);

CREATE TABLE races (
  id          TEXT PRIMARY KEY,
  site_id     INTEGER NOT NULL REFERENCES sites(id),
  task_id     TEXT,
  task        TEXT NOT NULL,
  mode        TEXT NOT NULL DEFAULT 'test',     -- test | seed | live
  status      TEXT NOT NULL DEFAULT 'running',  -- running | done | error
  started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  note        TEXT
);

CREATE TABLE ants (
  race_id       TEXT NOT NULL REFERENCES races(id) ON DELETE CASCADE,
  ant           TEXT NOT NULL,          -- cheap | mid | top
  provider      TEXT NOT NULL,
  model         TEXT NOT NULL,
  outcome       TEXT,                   -- solved | wrong | gave_up | out_of_steps | error
  steps         INTEGER NOT NULL DEFAULT 0,
  in_tokens     INTEGER NOT NULL DEFAULT 0,
  out_tokens    INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  est_usd       NUMERIC(12, 8) NOT NULL DEFAULT 0,
  answer        TEXT,
  cited_url     TEXT,
  grade_reason  TEXT,
  PRIMARY KEY (race_id, ant)
);

CREATE TABLE steps (
  race_id     TEXT NOT NULL REFERENCES races(id) ON DELETE CASCADE,
  ant         TEXT NOT NULL,
  n           INTEGER NOT NULL,
  tool        TEXT NOT NULL,
  arg         TEXT NOT NULL DEFAULT '',
  page_id     INTEGER REFERENCES pages(id) ON DELETE SET NULL,
  result_kind TEXT NOT NULL,            -- ok | empty_js | not_found | dead_link | loop | no_hits | answer | bad_call | error
  note        TEXT NOT NULL DEFAULT '',
  in_tokens   INTEGER NOT NULL DEFAULT 0,
  out_tokens  INTEGER NOT NULL DEFAULT 0,
  ms          INTEGER NOT NULL DEFAULT 0,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (race_id, ant, n)
);

CREATE TABLE fixes (
  id         SERIAL PRIMARY KEY,
  site_id    INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,  -- the copy the fix lives in
  kind       TEXT NOT NULL,             -- llms_txt | add_link | static_fallback
  payload    JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- DB-stored kill switch and caps for live races. Live is OFF until someone flips it in the DB.
CREATE TABLE budget (
  id            INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  live_enabled  BOOLEAN NOT NULL DEFAULT FALSE,
  per_ip_daily  INTEGER NOT NULL DEFAULT 1,
  global_daily  INTEGER NOT NULL DEFAULT 5,
  est_usd_cap   NUMERIC(10, 4) NOT NULL DEFAULT 0.10,
  est_usd_spent NUMERIC(12, 8) NOT NULL DEFAULT 0
);
INSERT INTO budget (id) VALUES (1);
