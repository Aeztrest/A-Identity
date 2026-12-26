-- The tables the backend has always created for itself on first use. IF NOT EXISTS, so running
-- this on a database already in use changes nothing.
CREATE TABLE IF NOT EXISTS app_state (id text PRIMARY KEY, data jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS spent_payments (hash text PRIMARY KEY);
CREATE TABLE IF NOT EXISTS celo_settlements (id bigserial PRIMARY KEY, data jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS x402_settlements (id bigserial PRIMARY KEY, data jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS stellar_settlements (id bigserial PRIMARY KEY, data jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS algorand_settlements (id bigserial PRIMARY KEY, data jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS gateway_settlements (id bigserial PRIMARY KEY, data jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS vtp_flows (flow_id text PRIMARY KEY, data jsonb NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS vtp_flows_payment_tx ON vtp_flows ((data->'payment'->>'txHash'));
CREATE INDEX IF NOT EXISTS vtp_flows_waiting_by_vault ON vtp_flows ((data->>'vault')) WHERE data->>'outcome' = 'awaiting_human';
CREATE TABLE IF NOT EXISTS arc_admitted_vaults (address text PRIMARY KEY, data jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS passkey_budgets (id text PRIMARY KEY, data jsonb NOT NULL);
