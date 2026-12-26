-- One row per record of the platform state (storage.ts, "the record store"). Creating it changes
-- nothing by itself: the backend uses it only with A_IDENTITY_STATE_STORE=records.
CREATE TABLE IF NOT EXISTS state_records (
  kind text NOT NULL,
  id text NOT NULL,
  data jsonb NOT NULL,
  deleted boolean NOT NULL DEFAULT false,
  writer text NOT NULL,
  rev bigserial NOT NULL,
  seq bigserial NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, id)
);
CREATE INDEX IF NOT EXISTS state_records_rev ON state_records (rev);
