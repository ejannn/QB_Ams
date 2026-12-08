// Phase 7.1: Financial details are deliberately separate from general asset editing.
// Admin can set them; Admin and Audit may view them; Custodian may not.
const express = require('express');
const pool = require('../db/pool');
const requireAuth = require('../middleware/requireAuth');
const requirePermission = require('../middleware/requirePermission');
const { writeAudit, AUDIT_ACTION } = require('../utils/audit');
const {
  validateFinancialInput, calculateDepreciation, parseDate, todayInManila,
} = require('../services/assetDepreciation');

const router = express.Router();
const ADMIN = 'admin';
const READ_ROLES = new Set(['admin', 'audit']);

function roleOf(req) {
  return String(req.user?.role || '').trim().toLowerCase();
}
function adminOnly(req, res, next) {
  if (roleOf(req) !== ADMIN) return res.status(403).json({ error: 'Only Admin may edit financial information.' });
  return next();
}
function financeRead(req, res, next) {
  if (!READ_ROLES.has(roleOf(req))) {
    return res.status(403).json({ error: 'Only Admin or Audit may view financial information.' });
  }
  return next();
}
function positiveAssetId(req, res, next) {
  const id = Number(req.params.assetId);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Valid assetId required.' });
  req.financialAssetId = id;
  return next();
}
const SELECT_FINANCIAL = `
  SELECT asset_id AS "assetId", acquisition_cost::text AS "acquisitionCost",
    residual_value::text AS "residualValue", useful_life_months AS "usefulLifeMonths",
    TO_CHAR(depreciation_start_date, 'YYYY-MM-DD') AS "depreciationStartDate"
  FROM asset_financials WHERE asset_id = $1`;

router.get('/:assetId/financials', requireAuth, requirePermission('Assets', 2), financeRead, positiveAssetId,
  async (req, res) => {
    let asOfDate;
    try {
      asOfDate = req.query.asOf === undefined ? todayInManila() : parseDate(req.query.asOf, 'asOf').iso;
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    try {
      const asset = await pool.query('SELECT 1 FROM assets WHERE asset_id = $1', [req.financialAssetId]);
      if (!asset.rows.length) return res.status(404).json({ error: 'Asset not found.' });
      const { rows } = await pool.query(SELECT_FINANCIAL, [req.financialAssetId]);
      return res.json({
        assetId: req.financialAssetId,
        asOfDate,
        financials: rows.length ? calculateDepreciation(rows[0], asOfDate) : null,
      });
    } catch (err) {
      console.error('Read asset financials failed:', err);
      return res.status(500).json({ error: 'Unable to retrieve asset financial information.' });
    }
  });

// Full replacement of the four input values. Omitted residualValue defaults to zero.
// Never update an asset's purchase_date or any photo records from here.
router.put('/:assetId/financials', requireAuth, adminOnly, positiveAssetId,
  async (req, res) => {
    let input;
    try { input = validateFinancialInput(req.body); }
    catch (err) { return res.status(400).json({ error: err.message }); }

    let client;
    let transactionStarted = false;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      transactionStarted = true;
      // Serializes financial edits against the same asset.
      const asset = await client.query('SELECT asset_id FROM assets WHERE asset_id = $1 FOR UPDATE', [req.financialAssetId]);
      if (!asset.rows.length) {
        await client.query('ROLLBACK'); transactionStarted = false;
        return res.status(404).json({ error: 'Asset not found.' });
      }
      const previous = await client.query('SELECT 1 FROM asset_financials WHERE asset_id = $1', [req.financialAssetId]);
      await client.query(`
        INSERT INTO asset_financials
          (asset_id, acquisition_cost, residual_value, useful_life_months, depreciation_start_date, updated_by)
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (asset_id) DO UPDATE SET
          acquisition_cost = EXCLUDED.acquisition_cost,
          residual_value = EXCLUDED.residual_value,
          useful_life_months = EXCLUDED.useful_life_months,
          depreciation_start_date = EXCLUDED.depreciation_start_date,
          updated_by = EXCLUDED.updated_by,
          updated_at = NOW()`,
      [req.financialAssetId, input.acquisitionCost, input.residualValue, input.usefulLifeMonths,
        input.depreciationStartDate, req.user.userId]);
      await writeAudit(client, req.user.userId, 'asset_financials', req.financialAssetId,
        previous.rows.length ? AUDIT_ACTION.UPDATE : AUDIT_ACTION.CREATE);
      const { rows } = await client.query(SELECT_FINANCIAL, [req.financialAssetId]);
      await client.query('COMMIT');
      transactionStarted = false;
      const asOfDate = todayInManila();
      return res.json({
        message: previous.rows.length ? 'Asset financial information updated.' : 'Asset financial information recorded.',
        assetId: req.financialAssetId,
        financials: calculateDepreciation(rows[0], asOfDate),
      });
    } catch (err) {
      if (transactionStarted && client) {
        try { await client.query('ROLLBACK'); } catch (rollbackErr) { console.error('Financial rollback failed:', rollbackErr); }
      }
      console.error('Save asset financials failed:', err);
      return res.status(500).json({ error: 'Unable to save asset financial information.' });
    } finally {
      if (client) client.release();
    }
  });

module.exports = router;
