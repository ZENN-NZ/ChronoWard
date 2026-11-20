import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeCsvCell,
  escHtml,
  parseTicketNum,
  validateHudPayload,
  evaluateMidnightRollover,
  formatHours,
  computeRotatedThemeId,
  shiftDateStr,
  diffDaysInclusive,
} from '../src/utils.js';

test('sanitizeCsvCell preserves numeric 0', () => {
  assert.equal(sanitizeCsvCell(0), '"0"');
});

test('sanitizeCsvCell preserves boolean false', () => {
  assert.equal(sanitizeCsvCell(false), '"false"');
});

test('sanitizeCsvCell handles null and undefined as empty strings', () => {
  assert.equal(sanitizeCsvCell(null), '""');
  assert.equal(sanitizeCsvCell(undefined), '""');
});

test('sanitizeCsvCell neutralizes formula injection triggers', () => {
  assert.equal(sanitizeCsvCell('=1+1'), '"\'=1+1"');
  assert.equal(sanitizeCsvCell('  +cmd'), '"\'  +cmd"');
  assert.equal(sanitizeCsvCell('@admin'), '"\'@admin"');
  assert.equal(sanitizeCsvCell('\t=cmd'), '"\'\t=cmd"');
  assert.equal(sanitizeCsvCell('\r=cmd'), '"\'\r=cmd"');
});

test('sanitizeCsvCell handles double quotes escaping', () => {
  assert.equal(sanitizeCsvCell('Task "Feature"'), '"Task ""Feature"""');
});

test('escHtml neutralizes HTML tags and special characters', () => {
  assert.equal(escHtml('<script>alert("xss")</script>'), '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
  assert.equal(escHtml("2026-01-01' OR '1'='1"), '2026-01-01&#39; OR &#39;1&#39;=&#39;1');
  assert.equal(escHtml('A & B'), 'A &amp; B');
  assert.equal(escHtml(null), '');
  assert.equal(escHtml(undefined), '');
});

test('parseTicketNum validates Dual 12/12 prefix and integer ID constraints', () => {
  assert.deepEqual(parseTicketNum(''), { prefix: '', id: '', isValid: true });
  assert.deepEqual(parseTicketNum(null), { prefix: '', id: '', isValid: true });
  assert.deepEqual(parseTicketNum('INC0012345'), { prefix: 'INC', id: '0012345', isValid: true });
  assert.deepEqual(parseTicketNum('RITM10000000'), { prefix: 'RITM', id: '10000000', isValid: true });
  assert.deepEqual(parseTicketNum('DEV-12345'), { prefix: 'DEV-', id: '12345', isValid: true });
  assert.deepEqual(parseTicketNum('123456789012'), { prefix: '', id: '123456789012', isValid: true });
  assert.deepEqual(parseTicketNum('SUPPORT'), { prefix: 'SUPPORT', id: '', isValid: true });

  // Invalid cases (> 12 chars prefix or > 12 digits ID or disallowed symbols)
  assert.equal(parseTicketNum('ABCDEFGHIJKL-123').isValid, true); // 12-char prefix + '-' delimiter + 3 digits
  assert.equal(parseTicketNum('CW-2026-1042').isValid, true);
  assert.equal(parseTicketNum('!!! $$$ 123').isValid, false); // disallowed punctuation/spaces
  assert.equal(parseTicketNum('INFRASTRUCTURE-12345').isValid, false); // Prefix "INFRASTRUCTURE" is 14 chars
  assert.equal(parseTicketNum('NINJA-1234567890123').isValid, false); // ID "1234567890123" is 13 digits
  assert.equal(parseTicketNum('1234567890123').isValid, false); // ID is 13 digits
});

test('validateHudPayload rejects invalid dates and payloads', () => {
  assert.equal(validateHudPayload(null).isValid, false);
  assert.equal(validateHudPayload({}).isValid, false);
  assert.equal(validateHudPayload({ date: '2025/01/01', row: {} }).isValid, false); // wrong format
  assert.equal(validateHudPayload({ date: '2025-01-01' }).isValid, false); // missing row
  assert.equal(validateHudPayload({ date: '2026-01-01', row: { ticketNum: 'INFRASTRUCTURE-12345' } }).isValid, false);
});

test('validateHudPayload clamps hours and sanitizes row', () => {
  const result = validateHudPayload({
    date: '2026-01-01',
    row: {
      timerId: 123, // not a string
      task: null, // should become empty string
      hours: 25, // should clamp to 24
      ot: 'yes', // should become true/false (truthy here)
      ticketNum: undefined
    }
  });
  
  assert.equal(result.isValid, true);
  assert.equal(result.safeRow.hours, 24);
  assert.equal(result.safeRow.task, ''); // fallback to empty string
  assert.equal(typeof result.safeRow.timerId, 'string');
});

test('evaluateMidnightRollover does not reset date when viewing past date on same calendar day', () => {
  const res = evaluateMidnightRollover('2026-10-27', '2026-10-27', '2026-10-25');
  assert.deepEqual(res, {
    dayChanged: false,
    shouldMoveCurrentDate: false,
    nextKnownToday: '2026-10-27',
  });
});

test('evaluateMidnightRollover moves currentDate only if user was viewing old today when midnight crosses', () => {
  const onOldToday = evaluateMidnightRollover('2026-10-27', '2026-10-28', '2026-10-27');
  assert.deepEqual(onOldToday, {
    dayChanged: true,
    shouldMoveCurrentDate: true,
    nextKnownToday: '2026-10-28',
  });

  const onHistoricalDate = evaluateMidnightRollover('2026-10-27', '2026-10-28', '2026-10-20');
  assert.deepEqual(onHistoricalDate, {
    dayChanged: true,
    shouldMoveCurrentDate: false,
    nextKnownToday: '2026-10-28',
  });
});

test('FUNC-02: computeRotatedThemeId handles negative clock skew without throwing', () => {
  const themes = [{ id: 'midnight' }, { id: 'obsidian' }, { id: 'aurora' }];
  const futureInstalledAt = Date.now() + 14 * 24 * 3600 * 1000; // 2 weeks in future (W = -2)
  const id = computeRotatedThemeId(themes, { theme: 'midnight', autoRotateTheme: true, installedAt: futureInstalledAt, themeBaseOffset: 0 }, Date.now());
  assert.equal(id, 'obsidian'); // (-2 mod 3 + 3) mod 3 === 1
  const disabled = computeRotatedThemeId(themes, { theme: 'aurora', autoRotateTheme: false, installedAt: futureInstalledAt, themeBaseOffset: 0 });
  assert.equal(disabled, 'aurora');
});

test('FUNC-05 & FUNC-07: formatHours preserves quarter-hours and DST-safe noon date math', () => {
  assert.equal(formatHours(0), '0.0');
  assert.equal(formatHours(0.5), '0.5');
  assert.equal(formatHours(0.25), '0.25');
  assert.equal(formatHours(7.75), '7.75');
  assert.equal(formatHours(8), '8.0');
  assert.equal(shiftDateStr('2026-03-08', 1), '2026-03-09');
  assert.equal(shiftDateStr('2026-11-01', -1), '2026-10-31');
  assert.equal(diffDaysInclusive('2026-01-01', '2026-12-31'), 365);
  assert.equal(diffDaysInclusive('2024-01-01', '2024-12-31'), 366);
});
