// Phase 7.2: exactly one optional receipt per asset, independent of the five-photo gallery.
// Only Admin may upload/replace/delete; Admin and Audit may read.
const express = require('express');
const multer = require('multer');
const pool = require('../db/pool');
const requireAuth = require('../middleware/requireAuth');
const requirePermission = require('../middleware/requirePermission');
const { writeAudit, AUDIT_ACTION } = require('../utils/audit');
const {
  MAX_RECEIPT_BYTES, newStorageKey, prepareReceipt, saveReceipt, readReceipt,
  removeNewReceipt, stageForDeletion, restoreStagedDeletion,
  finishStagedDeletion,
} = require('../services/localReceiptStorage');

const router = express.Router();
const readRoles = new Set(['admin', 'audit']);
const getRole = req => String(req.user?.role || '').trim().toLowerCase();
const adminOnly = (req, res, next) => getRole(req) === 'admin' ? next() : res.status(403).json({ error: 'Only Admin may manage receipts.' });
const allowRead = (req, res, next) => readRoles.has(getRole(req)) ? next() : res.status(403).json({ error: 'Only Admin or Audit may read receipts.' });
function assetId(req, res, next) {
  const id = Number(req.params.assetId);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Valid assetId required.' });
  req.receiptAssetId = id;
  next();
}
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_RECEIPT_BYTES, files: 1, fields: 0, parts: 1 },
});
function uploadOne(req, res, next) {
  upload.single('receipt')(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: err.message });
    }
    return res.status(400).json({ error: 'Invalid receipt upload.' });
  });
}
const receiptFields = `
  asset_id AS "assetId", mime_type AS "mimeType", original_filename AS "fileName",
  file_size_bytes::int AS "sizeBytes", TO_CHAR(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "uploadedAt"
`;
const findReceipt = `SELECT ${receiptFields} FROM asset_receipts WHERE asset_id = $1`;
const meta = (row) => row && ({ ...row, fileUrl: `/api/assets/${row.assetId}/receipt/file` });

router.get('/:assetId/receipt', requireAuth, requirePermission('Assets', 2), allowRead, assetId,
  async (req, res) => {
    try {
      const asset = await pool.query('SELECT 1 FROM assets WHERE asset_id = $1', [req.receiptAssetId]);
      if (!asset.rows.length) return res.status(404).json({ error: 'Asset not found.' });
      const { rows } = await pool.query(findReceipt, [req.receiptAssetId]);
      return res.json({ assetId: req.receiptAssetId, receipt: rows.length ? meta(rows[0]) : null });
    } catch (err) {
      console.error('Read receipt metadata failed:', err);
      return res.status(500).json({ error: 'Unable to retrieve receipt.' });
    }
  });
router.get('/:assetId/receipt/file', requireAuth, requirePermission('Assets', 2), allowRead, assetId,
  async (req, res) => {
    try {
      const { rows } = await pool.query(
        'SELECT storage_key, mime_type FROM asset_receipts WHERE asset_id = $1', [req.receiptAssetId]
      );
      if (!rows.length) return res.status(404).json({ error: 'Receipt not found.' });
      const file = await readReceipt(rows[0].storage_key, req.receiptAssetId);
      res.set('Cache-Control', 'private, no-store');
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('Content-Security-Policy', 'sandbox');
      // Force downloads even for PDF; frontends can render a blob preview if desired.
      res.set('Content-Disposition', `attachment; filename="asset-${req.receiptAssetId}-receipt.${rows[0].mime_type === 'application/pdf' ? 'pdf' : 'webp'}"`);
      return res.type(rows[0].mime_type).send(file);
    } catch (err) {
      if (err.code === 'ENOENT') return res.status(404).json({ error: 'Receipt file missing from storage.' });
      console.error('Read receipt file failed:', err);
      return res.status(500).json({ error: 'Unable to retrieve receipt file.' });
    }
  });

router.put('/:assetId/receipt', requireAuth, adminOnly, assetId, uploadOne, async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Upload one receipt in the "receipt" field.' });
  let receipt;
  try { receipt = await prepareReceipt(req.file); }
  catch (err) { return res.status(err.status || 400).json({ error: err.message }); }

  let client;
  let transactionStarted = false;
  let committed = false;
  let staged;
  let newKey;
  let newFileSaved = false;
  try {
    client = await pool.connect();
    await client.query('BEGIN'); transactionStarted = true;
    const asset = await client.query('SELECT 1 FROM assets WHERE asset_id = $1 FOR UPDATE', [req.receiptAssetId]);
    if (!asset.rows.length) {
      await client.query('ROLLBACK'); transactionStarted = false;
      return res.status(404).json({ error: 'Asset not found.' });
    }
    const previous = await client.query(
      'SELECT storage_key FROM asset_receipts WHERE asset_id = $1 FOR UPDATE', [req.receiptAssetId]
    );
    if (previous.rows.length) staged = await stageForDeletion(previous.rows[0].storage_key, req.receiptAssetId);
    newKey = newStorageKey(req.receiptAssetId, receipt.ext);
    await saveReceipt(newKey, req.receiptAssetId, receipt.bytes);
    newFileSaved = true;
    await client.query(`
      INSERT INTO asset_receipts (asset_id, storage_key, mime_type, original_filename, file_size_bytes, uploaded_by)
      VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (asset_id) DO UPDATE SET
        storage_key = EXCLUDED.storage_key, mime_type = EXCLUDED.mime_type,
        original_filename = EXCLUDED.original_filename, file_size_bytes = EXCLUDED.file_size_bytes,
        uploaded_by = EXCLUDED.uploaded_by, updated_at = NOW()
    `, [req.receiptAssetId, newKey, receipt.mimeType, receipt.originalFilename, receipt.bytes.length, req.user.userId]);
    await writeAudit(client, req.user.userId, 'asset_receipts', req.receiptAssetId,
      previous.rows.length ? AUDIT_ACTION.UPDATE : AUDIT_ACTION.CREATE);
    const { rows } = await client.query(findReceipt, [req.receiptAssetId]);
    await client.query('COMMIT'); committed = true; transactionStarted = false;
    if (staged) {
      try { await finishStagedDeletion(staged); }
      catch (cleanupErr) {
        console.error('Receipt replaced, but old file cleanup failed:', cleanupErr);
        return res.status(500).json({ error: 'Receipt replaced, but old file cleanup is incomplete. Contact administrator.' });
      }
    }
    return res.status(previous.rows.length ? 200 : 201).json({
      message: previous.rows.length ? 'Asset receipt replaced.' : 'Asset receipt uploaded.',
      assetId: req.receiptAssetId, receipt: meta(rows[0]),
    });
  } catch (err) {
    if (transactionStarted && client) {
      try { await client.query('ROLLBACK'); }
      catch (rollbackErr) { console.error('Receipt rollback failed:', rollbackErr); }
    }
    if (!committed) {
      if (newFileSaved) {
        try { await removeNewReceipt(newKey, req.receiptAssetId); }
        catch (cleanupErr) { console.error('New receipt cleanup failed:', cleanupErr); }
      }
      if (staged) {
        try { await restoreStagedDeletion(staged); }
        catch (restoreErr) { console.error('Receipt rollback restore failed:', restoreErr); }
      }
    }
    console.error('Upload or replace receipt failed:', err);
    return res.status(500).json({ error: 'Unable to save receipt. Check local storage.' });
  } finally {
    if (client) client.release();
  }
});

router.delete('/:assetId/receipt', requireAuth, adminOnly, assetId, async (req, res) => {
  let client;
  let transactionStarted = false;
  let committed = false;
  let staged;
  try {
    client = await pool.connect();
    await client.query('BEGIN'); transactionStarted = true;
    const asset = await client.query('SELECT 1 FROM assets WHERE asset_id = $1 FOR UPDATE', [req.receiptAssetId]);
    if (!asset.rows.length) {
      await client.query('ROLLBACK'); transactionStarted = false;
      return res.status(404).json({ error: 'Asset not found.' });
    }
    const existing = await client.query(
      'SELECT storage_key FROM asset_receipts WHERE asset_id = $1 FOR UPDATE', [req.receiptAssetId]
    );
    if (!existing.rows.length) {
      await client.query('ROLLBACK'); transactionStarted = false;
      return res.status(404).json({ error: 'Receipt not found.' });
    }
    staged = await stageForDeletion(existing.rows[0].storage_key, req.receiptAssetId);
    await client.query('DELETE FROM asset_receipts WHERE asset_id = $1', [req.receiptAssetId]);
    await writeAudit(client, req.user.userId, 'asset_receipts', req.receiptAssetId, AUDIT_ACTION.DELETE);
    await client.query('COMMIT'); committed = true; transactionStarted = false;
    try { await finishStagedDeletion(staged); }
    catch (cleanupErr) {
      console.error('Receipt metadata deleted, file cleanup incomplete:', cleanupErr);
      return res.status(500).json({ error: 'Receipt record deleted, but file cleanup is incomplete. Contact administrator.' });
    }
    return res.json({ message: 'Asset receipt permanently deleted from active storage.', assetId: req.receiptAssetId });
  } catch (err) {
    if (transactionStarted && client) {
      try { await client.query('ROLLBACK'); }
      catch (rollbackErr) { console.error('Receipt delete rollback failed:', rollbackErr); }
    }
    if (!committed && staged) {
      try { await restoreStagedDeletion(staged); }
      catch (restoreErr) { console.error('Receipt delete rollback restore failed:', restoreErr); }
    }
    console.error('Delete receipt failed:', err);
    return res.status(500).json({ error: 'Unable to delete receipt. Check local storage.' });
  } finally {
    if (client) client.release();
  }
});

module.exports = router;
