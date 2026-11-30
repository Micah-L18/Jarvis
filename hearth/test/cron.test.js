import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCron, nextRun } from '../server/cron.js';

const at = (s) => new Date(s);
const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

test('daily, weekday, weekly and hourly schedules', () => {
  // 2026-11-30 is a Monday.
  assert.equal(fmt(nextRun('30 8 * * *', at('2026-11-30T07:00:00'))), '2026-11-30 08:30');
  assert.equal(fmt(nextRun('30 8 * * *', at('2026-11-30T08:30:00'))), '2026-12-01 08:30');
  assert.equal(fmt(nextRun('0 9 * * 1-5', at('2026-12-04T10:00:00'))), '2026-12-07 09:00');
  assert.equal(fmt(nextRun('0 9 * * 0', at('2026-11-30T10:00:00'))), '2026-12-06 09:00');
  assert.equal(fmt(nextRun('0 9 * * 7', at('2026-11-30T10:00:00'))), '2026-12-06 09:00');
  assert.equal(fmt(nextRun('15 * * * *', at('2026-11-30T10:15:30'))), '2026-11-30 11:15');
  assert.equal(fmt(nextRun('*/20 * * * *', at('2026-11-30T10:21:00'))), '2026-11-30 10:40');
});

test('month and day-of-month rules, including the year boundary', () => {
  assert.equal(fmt(nextRun('0 0 1 1 *', at('2026-11-30T10:00:00'))), '2027-01-01 00:00');
  assert.equal(fmt(nextRun('0 12 31 * *', at('2026-11-30T13:00:00'))), '2026-12-31 12:00');
  // Both day fields restricted: either one fires.
  assert.equal(fmt(nextRun('0 6 15 * 2', at('2026-11-30T10:00:00'))), '2026-12-01 06:00');
});

test('malformed expressions are rejected with a readable reason', () => {
  assert.throws(() => parseCron('every day'), /five fields/);
  assert.throws(() => parseCron('61 * * * *'), /out of range/);
  assert.throws(() => parseCron('* * * * mon'), /Bad day of week/);
  assert.throws(() => parseCron('*/0 * * * *'), /step/);
});
