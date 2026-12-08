// Phase 7.1: Straight-line book value estimates in Philippine pesos (PHP).
// Store/report currency amounts as decimal strings, calculate using integer centavos.
// Policy: depreciation is recognized after each fully completed month of service.

const MAX_INTEGER_DIGITS = 12; // Matches NUMERIC(14,2) in migration 004.
const MAX_USEFUL_LIFE_MONTHS = 600;

function parseMoney(value, field) {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new Error(`${field} must be a non-negative peso amount with at most two decimal places.`);
  }
  const raw = String(value);
  const match = new RegExp(`^(0|[1-9]\\d{0,${MAX_INTEGER_DIGITS - 1}})(?:\\.(\\d{1,2}))?$`).exec(raw);
  if (!match) {
    throw new Error(`${field} must be a non-negative peso amount with at most two decimal places.`);
  }
  const [whole, fraction = ''] = [match[1], match[2]];
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents)) throw new Error(`${field} is too large.`);
  return cents;
}

function formatMoney(cents) {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error('Invalid centavo amount.');
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

function parseDate(raw, field) {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    throw new Error(`${field} must be a date in YYYY-MM-DD format.`);
  }
  const [year, month, day] = raw.split('-').map(Number);
  if (year < 1900 || year > 2199 || month < 1 || month > 12 || day < 1 || day > 31) {
    throw new Error(`${field} must be a real date between 1900 and 2199.`);
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) {
    throw new Error(`${field} must be a real calendar date.`);
  }
  return { year, month, day, iso: raw };
}

function parseLife(value) {
  if (!(typeof value === 'number' || typeof value === 'string') || !/^[1-9]\d{0,2}$/.test(String(value))) {
    throw new Error('usefulLifeMonths must be a whole number between 1 and 600.');
  }
  const months = Number(value);
  if (!Number.isSafeInteger(months) || months > MAX_USEFUL_LIFE_MONTHS) {
    throw new Error('usefulLifeMonths must be a whole number between 1 and 600.');
  }
  return months;
}

function validateFinancialInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('A financial information object is required.');
  }
  const acquisitionCents = parseMoney(input.acquisitionCost, 'acquisitionCost');
  const residualCents = parseMoney(input.residualValue === undefined ? '0' : input.residualValue, 'residualValue');
  if (residualCents > acquisitionCents) {
    throw new Error('residualValue cannot exceed acquisitionCost.');
  }
  const usefulLifeMonths = parseLife(input.usefulLifeMonths);
  const depreciationStartDate = parseDate(input.depreciationStartDate, 'depreciationStartDate').iso;
  return {
    acquisitionCost: formatMoney(acquisitionCents),
    residualValue: formatMoney(residualCents),
    usefulLifeMonths,
    depreciationStartDate,
  };
}

// A month completes on its corresponding calendar day, capped to the month's last day.
// Example: January 31 -> February 28 in a non-leap year counts as one month.
function fullMonthsBetween(start, end) {
  if (end.iso < start.iso) return 0;
  let months = (end.year - start.year) * 12 + (end.month - start.month);
  const lastDay = new Date(Date.UTC(end.year, end.month, 0)).getUTCDate();
  const anniversaryDay = Math.min(start.day, lastDay);
  if (end.day < anniversaryDay) months--;
  return Math.max(0, months);
}

function roundRatioCents(amountCents, numerator, denominator) {
  // BigInt avoids losing centavo precision for large recorded acquisition costs.
  const product = BigInt(amountCents) * BigInt(numerator);
  return Number((product + BigInt(denominator) / 2n) / BigInt(denominator));
}

function calculateDepreciation(financial, asOfDate) {
  const valid = validateFinancialInput(financial);
  const start = parseDate(valid.depreciationStartDate, 'depreciationStartDate');
  const end = parseDate(asOfDate, 'asOfDate');
  const acquisition = parseMoney(valid.acquisitionCost, 'acquisitionCost');
  const residual = parseMoney(valid.residualValue, 'residualValue');
  const depreciable = acquisition - residual;
  const completedMonths = fullMonthsBetween(start, end);
  const monthsDepreciated = Math.min(completedMonths, valid.usefulLifeMonths);
  // Rounded once at the reporting date; at the end of life this equals depreciable cost exactly.
  const accumulated = roundRatioCents(depreciable, monthsDepreciated, valid.usefulLifeMonths);
  const monthly = roundRatioCents(depreciable, 1, valid.usefulLifeMonths);
  const annual = roundRatioCents(depreciable, 12, valid.usefulLifeMonths);
  return {
    currency: 'PHP',
    method: 'straight_line',
    acquisitionCost: valid.acquisitionCost,
    residualValue: valid.residualValue,
    usefulLifeMonths: valid.usefulLifeMonths,
    depreciationStartDate: valid.depreciationStartDate,
    asOfDate: end.iso,
    depreciableAmount: formatMoney(depreciable),
    monthlyDepreciation: formatMoney(monthly),
    annualDepreciation: formatMoney(annual),
    monthsDepreciated,
    accumulatedDepreciation: formatMoney(accumulated),
    netBookValue: formatMoney(acquisition - accumulated),
    isFullyDepreciated: monthsDepreciated === valid.usefulLifeMonths,
  };
}

function todayInManila(now = new Date()) {
  const items = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const fields = Object.fromEntries(items.map(({ type, value }) => [type, value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

module.exports = {
  validateFinancialInput, calculateDepreciation, parseDate, todayInManila,
};
