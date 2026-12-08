// Database-independent validation for Phase 7.1. No .env or PostgreSQL required.
const assert = require('node:assert/strict');
const { validateFinancialInput, calculateDepreciation, parseDate, todayInManila } =
  require('../src/services/assetDepreciation');

const input = {
  acquisitionCost: '30000.00', residualValue: '3000.00',
  usefulLifeMonths: 60, depreciationStartDate: '2024-01-15',
};
const years2 = calculateDepreciation(input, '2026-01-15');
assert.equal(years2.annualDepreciation, '5400.00');
assert.equal(years2.monthlyDepreciation, '450.00');
assert.equal(years2.accumulatedDepreciation, '10800.00');
assert.equal(years2.netBookValue, '19200.00');
assert.equal(years2.monthsDepreciated, 24);
assert.equal(calculateDepreciation(input, '2024-02-14').monthsDepreciated, 0);
assert.equal(calculateDepreciation(input, '2024-02-15').monthsDepreciated, 1);
assert.equal(calculateDepreciation(input, '2023-12-31').netBookValue, '30000.00');
assert.equal(calculateDepreciation(input, '2100-12-31').netBookValue, '3000.00');
assert.equal(calculateDepreciation(input, '2100-12-31').isFullyDepreciated, true);
assert.equal(calculateDepreciation({ ...input, residualValue: '0' }, '2100-12-31').netBookValue, '0.00');
assert.equal(calculateDepreciation({ ...input, acquisitionCost: '0', residualValue: '0' }, '2100-12-31').netBookValue, '0.00');
assert.equal(calculateDepreciation({ ...input, depreciationStartDate: '2025-01-31' }, '2025-02-28').monthsDepreciated, 1);
assert.equal(calculateDepreciation({ ...input, depreciationStartDate: '2024-01-31' }, '2024-02-29').monthsDepreciated, 1);
assert.equal(calculateDepreciation({ ...input, depreciationStartDate: '2025-01-31' }, '2025-02-27').monthsDepreciated, 0);
assert.equal(calculateDepreciation({ acquisitionCost: '100.00', residualValue: '0', usefulLifeMonths: 3, depreciationStartDate: '2025-01-01' }, '2025-04-01').accumulatedDepreciation, '100.00');
assert.equal(validateFinancialInput({ ...input, residualValue: undefined }).residualValue, '0.00');
assert.equal(calculateDepreciation({ acquisitionCost: '999999999999.99', residualValue: '0', usefulLifeMonths: 600, depreciationStartDate: '2025-01-01' }, '2100-01-01').netBookValue, '0.00');
assert.equal(validateFinancialInput({ ...input, acquisitionCost: '12.5', residualValue: '0' }).acquisitionCost, '12.50');
assert.throws(() => validateFinancialInput({ ...input, acquisitionCost: '-1' }), /acquisitionCost/);
assert.throws(() => validateFinancialInput({ ...input, acquisitionCost: '10.005' }), /acquisitionCost/);
assert.throws(() => validateFinancialInput({ ...input, residualValue: '30001' }), /residualValue/);
assert.throws(() => validateFinancialInput({ ...input, usefulLifeMonths: 0 }), /usefulLifeMonths/);
assert.throws(() => validateFinancialInput({ ...input, usefulLifeMonths: 601 }), /usefulLifeMonths/);
assert.throws(() => validateFinancialInput({ ...input, depreciationStartDate: '2025-02-29' }), /date/);
assert.throws(() => parseDate('2024-13-01','asOf'), /date/);
assert.equal(todayInManila(new Date('2026-11-19T16:30:00.000Z')), '2026-11-20');
console.log('Phase 7.1 depreciation self-test passed (currency, validation, leap dates, month anniversaries, zero and residual values).');
