// QRBAMS Phase 7.2: isolated, authenticated receipt storage (never express.static).
// No application trash. Pending-delete names are temporary transaction safety files only.
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const sharp = require('sharp');

const MAX_RECEIPT_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 25_000_000;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const STORAGE_KEY_RE = new RegExp(`^([1-9]\\d*)/(${UUID}\\.(?:pdf|webp))$`, 'i');
const PENDING_RE = new RegExp(`^(${UUID}\\.(?:pdf|webp))\\.pending-delete-(${UUID})$`, 'i');

function storageRoot() {
  const configured = process.env.ASSET_RECEIPT_DIR;
  if (configured && !path.isAbsolute(configured)) {
    throw new Error('ASSET_RECEIPT_DIR must be an absolute path.');
  }
  return path.resolve(configured || path.join(process.cwd(), '..', 'QRBAMS-DATA', 'asset-receipts'));
}
function assetNumber(assetId) {
  const value = Number(assetId);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error('Invalid receipt asset ID.');
  return value;
}
function validateStorageKey(key, assetId) {
  const match = typeof key === 'string' ? STORAGE_KEY_RE.exec(key) : null;
  if (!match || Number(match[1]) !== assetNumber(assetId)) throw new Error('Invalid receipt storage key.');
  return match;
}
function pathForKey(key, assetId) {
  const match = validateStorageKey(key, assetId);
  return path.join(storageRoot(), match[1], match[2]);
}
function newStorageKey(assetId, ext) {
  if (!['pdf', 'webp'].includes(ext)) throw new Error('Invalid receipt format.');
  return `${assetNumber(assetId)}/${randomUUID()}.${ext}`;
}
function cleanFilename(name) {
  const cleaned = String(name || 'receipt')
    .split(/[\\/]/).pop()
    .replace(/[\x00-\x1F\x7F<>:"|?*]/g, '_')
    .trim().slice(0, 180);
  return cleaned || 'receipt';
}
function receiptError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

// Magic-byte validation; user-supplied MIME type and filename are not trusted.
// PDFs are served as DOWNLOADS with nosniff, never embedded or executed in the app origin.
async function prepareReceipt(file) {
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length < 1) {
    throw receiptError('Upload one receipt in the "receipt" field.');
  }
  const data = file.buffer;
  if (data.length > MAX_RECEIPT_BYTES) throw receiptError('Receipt exceeds 8 MB.', 413);
  const originalFilename = cleanFilename(file.originalname);
  if (data.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    // Minimal sanity check; this is not a PDF antivirus scanner.
    if (!data.subarray(Math.max(0, data.length - 4096)).includes(Buffer.from('%%EOF'))) {
      throw receiptError('Invalid PDF receipt.');
    }
    return { bytes: data, mimeType: 'application/pdf', ext: 'pdf', originalFilename };
  }
  let metadata;
  try {
    metadata = await sharp(data, { limitInputPixels: MAX_IMAGE_PIXELS, animated: false }).metadata();
  } catch (_) {
    throw receiptError('Only valid JPEG, PNG, or PDF receipts are supported.');
  }
  if (!['jpeg', 'png'].includes(metadata.format) || !metadata.width || !metadata.height ||
      metadata.width * metadata.height > MAX_IMAGE_PIXELS || (metadata.pages || 1) !== 1) {
    throw receiptError('Receipt images must be still JPEG or PNG up to 25 megapixels.');
  }
  let bytes;
  try {
    // Lossless WebP preserves legibility and removes image EXIF/GPS metadata.
    bytes = await sharp(data, { limitInputPixels: MAX_IMAGE_PIXELS })
      .rotate().resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true })
      .webp({ lossless: true, effort: 4 }).toBuffer();
  } catch (_) {
    throw receiptError('Unable to process receipt image.');
  }
  if (bytes.length > MAX_RECEIPT_BYTES) {
    throw receiptError('Optimized receipt exceeds 8 MB. Use a smaller image or PDF.', 413);
  }
  return { bytes, mimeType: 'image/webp', ext: 'webp', originalFilename };
}
async function saveReceipt(key, assetId, bytes) {
  const target = pathForKey(key, assetId);
  await fs.mkdir(path.dirname(target), { recursive: true });
  try {
    await fs.writeFile(target, bytes, { flag: 'wx' });
  } catch (err) {
    // writeFile can leave a partial file on disk; this name is a fresh random UUID.
    try { await fs.unlink(target); }
    catch (cleanupErr) { if (cleanupErr.code !== 'ENOENT') console.error('Partial receipt file cleanup failed:', cleanupErr); }
    throw err;
  }
  return target;
}
async function readReceipt(key, assetId) { return fs.readFile(pathForKey(key, assetId)); }
async function removeNewReceipt(key, assetId) {
  if (!key) return;
  try { await fs.unlink(pathForKey(key, assetId)); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
}
async function stageForDeletion(key, assetId) {
  const original = pathForKey(key, assetId);
  const staged = `${original}.pending-delete-${randomUUID()}`;
  await fs.rename(original, staged);
  return { original, staged };
}
async function restoreStagedDeletion(stage) { if (stage) await fs.rename(stage.staged, stage.original); }
async function finishStagedDeletion(stage) { if (stage) await fs.unlink(stage.staged); }

// Crash reconciliation: restore when DB still references the receipt, otherwise unlink.
// Restoring is for failed/incomplete server transactions, NOT an end-user recovery feature.
async function reconcilePendingReceiptDeletions(pool) {
  const root = storageRoot();
  let directories;
  try { directories = await fs.readdir(root, { withFileTypes: true }); }
  catch (err) { if (err.code === 'ENOENT') return; throw err; }
  for (const dir of directories) {
    if (!dir.isDirectory() || !/^[1-9]\d*$/.test(dir.name)) continue;
    const assetId = Number(dir.name);
    if (!Number.isSafeInteger(assetId)) continue;
    const folder = path.join(root, dir.name);
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const match = PENDING_RE.exec(entry.name);
      if (!match) continue;
      const key = `${assetId}/${match[1]}`;
      const original = path.join(folder, match[1]);
      const staged = path.join(folder, entry.name);
      const { rows } = await pool.query(
        'SELECT 1 FROM asset_receipts WHERE asset_id = $1 AND storage_key = $2 LIMIT 1',
        [assetId, key]
      );
      if (rows.length) {
        // No clobbering a competing file if reconciliation encounters a conflict.
        try { await fs.access(original); console.warn('Receipt recovery conflict:', key); }
        catch (err) {
          if (err.code !== 'ENOENT') throw err;
          await fs.rename(staged, original);
        }
      } else {
        await fs.unlink(staged);
      }
    }
  }
}
module.exports = {
  MAX_RECEIPT_BYTES, storageRoot, pathForKey, newStorageKey, prepareReceipt,
  saveReceipt, readReceipt, removeNewReceipt,
  stageForDeletion, restoreStagedDeletion, finishStagedDeletion,
  reconcilePendingReceiptDeletions,
};
