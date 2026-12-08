-- Phase 7.2: one optional supporting receipt per asset. This is not a procurement module.
-- Execute only against the laptop's local development ams_db until approved deployment.
CREATE TABLE IF NOT EXISTS asset_receipts (
  asset_id INT PRIMARY KEY REFERENCES assets(asset_id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL UNIQUE,
  mime_type VARCHAR(32) NOT NULL CHECK (mime_type IN ('application/pdf', 'image/webp')),
  original_filename VARCHAR(180) NOT NULL,
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 8388608),
  uploaded_by INT REFERENCES users(user_id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE asset_receipts IS 'Optional single receipt per asset, stored separately from asset_photos; no procurement workflow.';
