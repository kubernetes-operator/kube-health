// Metric presentation & aggregation rules (docs/02).
// - not_observed / not_supported are never rendered as 0 or as normal.
// - value null with observation=observed means "not computable" (e.g. ratio with zero denominator) → N/A.
// - Different units are never summed or compared.

const UNIT_SHORT = {
  'requests/s': 'RPS',
  'queries/s': 'QPS',
  'Mb/s': 'Mb/s',
  'packets/s': 'pps',
  ms: 'ms',
  '%': '%',
  MiB: 'MiB',
  GiB: 'GiB',
  count: '',
  'flows/s': 'flows/s',
  mcore: 'mCPU',
};

export function unitShort(unit) {
  return unit in UNIT_SHORT ? UNIT_SHORT[unit] : unit;
}

export function formatNumber(v) {
  if (typeof v !== 'number') return String(v);
  if (Math.abs(v) >= 1000 && Number.isInteger(v)) return v.toLocaleString('en-US');
  return String(v);
}

/** Plain value with unit, no observation decoration. Returns null if value missing. */
export function valueText(metric, { thousands = false } = {}) {
  if (!metric || metric.value === null || metric.value === undefined) return null;
  const u = unitShort(metric.unit);
  const num = thousands ? formatNumber(metric.value) : String(metric.value);
  if (!u) return num;
  if (u === '%') return num + '%';
  return num + ' ' + u;
}

/**
 * Full presentation text for a metric.
 *  observed + value   → "320 RPS"
 *  observed + null    → "N/A"
 *  stale + value      → "320 RPS (stale)"
 *  not_observed       → "미관측"
 *  not_supported      → "미지원"
 *  missing metric     → "미관측"
 */
export function fmt(metric, opts) {
  if (!metric) return '미관측';
  switch (metric.observation) {
    case 'not_observed': return '미관측';
    case 'not_supported': return '미지원';
    case 'stale': {
      const t = valueText(metric, opts);
      return (t ?? 'N/A') + ' (stale)';
    }
    default: return valueText(metric, opts) ?? 'N/A';
  }
}

/** CSS class hinting the observation state of a metric value. */
export function obsClass(metric) {
  if (!metric) return 'status-unknown';
  return metric.observation === 'observed' ? '' : 'status-unknown';
}

/** Is this a current, numeric observation usable for traffic rendering? */
export function isLive(metric) {
  return !!metric && metric.observation === 'observed' && typeof metric.value === 'number';
}

/**
 * Sum metrics only if they share unit and window and all are observed numbers.
 * Returns a derived metric, or a metric with value null + reason if not summable.
 */
export function sumMetrics(metrics, name) {
  const list = metrics.filter(Boolean);
  if (!list.length) return null;
  const unit = list[0].unit;
  const win = list[0].window_seconds;
  if (list.some((m) => m.unit !== unit || m.window_seconds !== win)) {
    throw new Error('sumMetrics: unit/window mismatch for ' + name);
  }
  const base = { name, unit, window_seconds: win, source: list[0].source, observed_at: oldest(list) };
  if (list.some((m) => m.observation === 'not_observed' || m.observation === 'not_supported')) {
    return { ...base, value: null, observation: 'not_observed' };
  }
  if (list.some((m) => m.value === null)) return { ...base, value: null, observation: worstObs(list) };
  return { ...base, value: Math.round(list.reduce((a, m) => a + m.value, 0) * 100) / 100, observation: worstObs(list) };
}

/**
 * Worst (max) of a latency percentile across items. This is NOT an aggregate percentile;
 * label it as "worst". Items with null (N/A) are excluded; if all are null → N/A.
 */
export function maxMetric(metrics, name) {
  const list = metrics.filter(Boolean);
  if (!list.length) return null;
  const unit = list[0].unit;
  if (list.some((m) => m.unit !== unit)) throw new Error('maxMetric: unit mismatch for ' + name);
  const nums = list.filter((m) => typeof m.value === 'number' && (m.observation === 'observed' || m.observation === 'stale'));
  const base = { name, unit, window_seconds: list[0].window_seconds, source: list[0].source, observed_at: oldest(list) };
  if (!nums.length) {
    const unobserved = list.every((m) => m.observation === 'not_observed' || m.observation === 'not_supported');
    return { ...base, value: null, observation: unobserved ? 'not_observed' : worstObs(list) };
  }
  return { ...base, value: Math.max(...nums.map((m) => m.value)), observation: worstObs(list) };
}

function worstObs(list) {
  const order = ['observed', 'stale', 'not_observed', 'not_supported'];
  return list.reduce((w, m) => (order.indexOf(m.observation) > order.indexOf(w) ? m.observation : w), 'observed');
}

function oldest(list) {
  return list.map((m) => m.observed_at).filter(Boolean).sort()[0];
}

export function fmtTime(iso) {
  if (!iso) return 'N/A';
  return iso.replace('T', ' ').replace(/\.\d+Z$/, 'Z').replace(/:00Z$/, ':00Z');
}
