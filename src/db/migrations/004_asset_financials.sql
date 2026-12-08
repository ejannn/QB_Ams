-- Phase 7.1 — recorded cost and straight-line depreciation inputs only.
-- Run ONLY on the isolated development database until deployment approval.
-- Currency: Philippine pesos; NUMERIC avoids binary floating point in PostgreSQL.

CREATE TABLE IF NOT EXISTS asset_financials (
  asset_id INT PRIMARY KEY REFERENCES assets(asset_id) ON DELETE CASCADE,
  acquisition_cost NUMERIC(14,2) NOT NULL CHECK (acquisition_cost >= 0),
  residual_value NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (residual_value >= 0),
  useful_life_months SMALLINT NOT NULL CHECK (useful_life_months BETWEEN 1 AND 600),
  depreciation_start_date DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by INT REFERENCES users(user_id) ON DELETE SET NULL,
  CONSTRAINT asset_financials_residual_le_cost CHECK (residual_value <= acquisition_cost)
);

COMMENT ON TABLE asset_financials IS 'Optional recorded acquisition cost and straight-line depreciation settings per asset; no procurement workflow.';
