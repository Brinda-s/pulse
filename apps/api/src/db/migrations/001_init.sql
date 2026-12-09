CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE services (
  id          SERIAL PRIMARY KEY,
  slug        TEXT UNIQUE NOT NULL,
  name        TEXT NOT NULL,
  tier        INT  NOT NULL DEFAULT 2,
  owner_team  TEXT NOT NULL,
  runbook     TEXT NOT NULL DEFAULT ''
);

CREATE TABLE deploys (
  id           SERIAL PRIMARY KEY,
  service_id   INT NOT NULL REFERENCES services(id),
  version      TEXT NOT NULL,
  author       TEXT NOT NULL,
  summary      TEXT NOT NULL DEFAULT '',
  deployed_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX deploys_service_time ON deploys (service_id, deployed_at DESC);

CREATE TABLE incidents (
  id               SERIAL PRIMARY KEY,
  title            TEXT NOT NULL,
  severity         TEXT NOT NULL CHECK (severity IN ('SEV1','SEV2','SEV3','SEV4')),
  status           TEXT NOT NULL DEFAULT 'triggered'
                   CHECK (status IN ('triggered','acknowledged','mitigated','resolved')),
  service_id       INT REFERENCES services(id),
  fingerprint      TEXT,
  summary          TEXT NOT NULL DEFAULT '',
  resolution       TEXT,
  commander        TEXT,
  alert_count      INT NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  acknowledged_at  TIMESTAMPTZ,
  mitigated_at     TIMESTAMPTZ,
  resolved_at      TIMESTAMPTZ
);
-- At most one open incident per alert fingerprint: alert storms collapse into one room,
-- and the guarantee holds even with many API replicas ingesting at once.
CREATE UNIQUE INDEX incidents_open_fingerprint
  ON incidents (fingerprint) WHERE status <> 'resolved' AND fingerprint IS NOT NULL;
CREATE INDEX incidents_status_created ON incidents (status, created_at DESC);
CREATE INDEX incidents_text_trgm
  ON incidents USING gin ((title || ' ' || summary || ' ' || coalesce(resolution, '')) gin_trgm_ops);

CREATE TABLE incident_events (
  id           BIGSERIAL PRIMARY KEY,
  incident_id  INT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL,
  author       TEXT NOT NULL,
  body         TEXT NOT NULL,
  meta         JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX incident_events_timeline ON incident_events (incident_id, id);
