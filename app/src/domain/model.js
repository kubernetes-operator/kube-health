// Domain enums. Health and observation are independent axes (docs/02).
export const HEALTH = Object.freeze(['healthy', 'degraded', 'critical', 'unknown']);
export const OBSERVATION = Object.freeze(['observed', 'stale', 'not_observed', 'not_supported']);
export const EVIDENCE = Object.freeze(['observed', 'declared', 'inferred']);
export const EDGE_KINDS = Object.freeze(['ingress', 'egress', 'internal', 'cross_namespace', 'dns', 'storage', 'control', 'cni', 'ownership', 'binding']);

const HEALTH_RANK = { healthy: 0, unknown: 1, degraded: 2, critical: 3 };

/** Visual status class used by the approved CSS: '' | warn | bad | unknown */
export function statusClass(health) {
  return { critical: 'bad', degraded: 'warn', unknown: 'unknown' }[health] || '';
}

export function healthLabel(health) {
  return { healthy: '정상', degraded: '경고', critical: '장애', unknown: '미관측' }[health] || '미관측';
}

export function observationLabel(obs) {
  return { observed: '관측됨', stale: 'Stale (지연)', not_observed: '미관측', not_supported: '미지원' }[obs] || obs;
}

export function evidenceLabel(ev) {
  return { observed: 'Observed · 실측', declared: 'Declared · 선언', inferred: 'Inferred · 추정' }[ev] || ev;
}

/**
 * Worst health among items. critical > degraded > unknown > healthy.
 * Unknown is never promoted to healthy; but it does not mask a known failure.
 */
export function worstHealth(list) {
  let worst = 'healthy';
  let any = false;
  for (const h of list) {
    if (!h) continue;
    any = true;
    if (HEALTH_RANK[h] > HEALTH_RANK[worst]) worst = h;
  }
  return any ? worst : 'unknown';
}

/** Rollup for a scope: critical/degraded dominate; otherwise unknown if any core item is unknown. */
export function rollupHealth(coreHealths) {
  return worstHealth(coreHealths);
}
