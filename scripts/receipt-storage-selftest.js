// Run from backend root: node scripts/receipt-storage-selftest.js
// Does not touch PostgreSQL or configured receipt storage.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const receipts = require('../src/services/localReceiptStorage');
(async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'qrbams-receipt-test-'));
  const originalEnv = process.env.ASSET_RECEIPT_DIR;
  process.env.ASSET_RECEIPT_DIR = folder;
  try {
    const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
    const prepared = await receipts.prepareReceipt({ buffer: pdfBytes, originalname: '../../receipt.pdf', mimetype: 'image/png' });
    assert.equal(prepared.mimeType, 'application/pdf');
    assert.equal(prepared.originalFilename, 'receipt.pdf');
    const pdfKey = receipts.newStorageKey(1, 'pdf');
    await receipts.saveReceipt(pdfKey, 1, prepared.bytes);
    assert.deepEqual(await receipts.readReceipt(pdfKey, 1), pdfBytes);
    assert.throws(() => receipts.pathForKey('../secret', 1));
    assert.throws(() => receipts.pathForKey(pdfKey, 2));
    const stage = await receipts.stageForDeletion(pdfKey, 1);
    await receipts.restoreStagedDeletion(stage);
    assert.deepEqual(await receipts.readReceipt(pdfKey, 1), pdfBytes);
    const secondStage = await receipts.stageForDeletion(pdfKey, 1);
    await receipts.finishStagedDeletion(secondStage);
    await assert.rejects(receipts.readReceipt(pdfKey, 1), { code: 'ENOENT' });
    await assert.rejects(receipts.prepareReceipt({ buffer: Buffer.from('not a receipt'), originalname: 'fake.pdf' }));
    const img = await sharp({ create: { width: 240, height: 350, channels: 3, background: 'white' } }).png().toBuffer();
    const preparedImage = await receipts.prepareReceipt({ buffer: img, originalname: 'receipt.png' });
    assert.equal(preparedImage.mimeType, 'image/webp');
    assert.equal((await sharp(preparedImage.bytes).metadata()).format, 'webp');
    const imgKey = receipts.newStorageKey(2, 'webp');
    await receipts.saveReceipt(imgKey, 2, preparedImage.bytes);
    await receipts.removeNewReceipt(imgKey, 2);
    await assert.rejects(receipts.readReceipt(imgKey, 2), { code: 'ENOENT' });
    // Pending-file reconciliation with mock DB results (no network/database).
    const pending = receipts.newStorageKey(3, 'pdf');
    await receipts.saveReceipt(pending, 3, prepared.bytes);
    await receipts.stageForDeletion(pending, 3);
    await receipts.reconcilePendingReceiptDeletions({ query: async () => ({ rows: [{ exists: 1 }] }) });
    assert.deepEqual(await receipts.readReceipt(pending, 3), prepared.bytes);
    const pending2 = await receipts.stageForDeletion(pending, 3);
    await receipts.reconcilePendingReceiptDeletions({ query: async () => ({ rows: [] }) });
    await assert.rejects(receipts.readReceipt(pending, 3), { code: 'ENOENT' });
    await assert.rejects(fs.access(pending2.staged), { code: 'ENOENT' });
    console.log('Phase 7.2 receipt self-test passed (PDF, image, validation, isolation, rollback, deletion, reconciliation).');
  } finally {
    if (originalEnv === undefined) delete process.env.ASSET_RECEIPT_DIR;
    else process.env.ASSET_RECEIPT_DIR = originalEnv;
    await fs.rm(folder, { recursive: true, force: true });
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
