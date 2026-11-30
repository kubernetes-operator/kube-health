import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmt, sumMetrics, maxMetric } from '../../app/src/domain/format.js';
import { worstHealth } from '../../app/src/domain/model.js';
import { metric } from '../../app/src/adapters/mock/template.js';

test('A12: zero, N/A, not observed, not supported and stale are all distinct', () => {
  assert.equal(fmt(metric('r', 0, 'requests/s', 'x')), '0 RPS');
  assert.equal(fmt(metric('r', null, 'requests/s', 'x')), 'N/A');
  assert.equal(fmt(metric('r', 5, 'requests/s', 'x', 60, 'not_observed')), '미관측');
  assert.equal(fmt(metric('r', 5, 'requests/s', 'x', 60, 'not_supported')), '미지원');
  assert.equal(fmt(metric('r', 320, 'requests/s', 'x', 60, 'stale')), '320 RPS (stale)');
  assert.equal(fmt(undefined), '미관측');
});

test('not_observed metrics never carry a value (schema rule)', () => {
  assert.equal(metric('r', 42, 'ms', 'x', 60, 'not_observed').value, null);
});

test('worst p95 is the maximum of individual values, N/A excluded', () => {
  const m = maxMetric([metric('a', 24, 'ms', 's'), metric('b', null, 'ms', 's'), metric('c', 42, 'ms', 's')], 'worst');
  assert.equal(m.value, 42);
  const none = maxMetric([metric('a', null, 'ms', 's')], 'worst');
  assert.equal(none.value, null);
  assert.equal(fmt(none), 'N/A');
});

test('different units are never summed or compared', () => {
  assert.throws(() => sumMetrics([metric('a', 1, 'requests/s', 's'), metric('b', 1, 'queries/s', 's')], 'x'), /unit/);
  assert.throws(() => maxMetric([metric('a', 1, 'Mb/s', 's'), metric('b', 1, 'packets/s', 's')], 'x'), /unit/);
  assert.equal(sumMetrics([metric('a', 320, 'requests/s', 's'), metric('b', 280, 'requests/s', 's')], 'x').value, 600);
});

test('sum with an unobserved member is not computed (no silent zero)', () => {
  const m = sumMetrics([metric('a', 320, 'requests/s', 's'), metric('b', 9, 'requests/s', 's', 60, 'not_observed')], 'x');
  assert.equal(m.value, null);
  assert.equal(fmt(m), '미관측');
});

test('worstHealth: failures dominate, unknown never promoted to healthy', () => {
  assert.equal(worstHealth(['healthy', 'critical', 'unknown']), 'critical');
  assert.equal(worstHealth(['healthy', 'unknown']), 'unknown');
  assert.equal(worstHealth([]), 'unknown');
});
