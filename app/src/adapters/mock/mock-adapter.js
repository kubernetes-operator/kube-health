import { CLUSTERS, buildBaseSnapshot } from './template.js';
import { SCENARIOS, applyScenario } from './scenarios.js';
import { assertAdapter } from '../adapter.js';

/** Deterministic, offline mock adapter. Each call builds a fresh snapshot (no cross-cluster sharing). */
export function createMockAdapter() {
  const cache = new Map();
  return assertAdapter({
    kind: 'mock',
    listClusters: () => CLUSTERS.map((c) => ({ ...c })),
    scenarios: () => SCENARIOS.map((s) => ({ ...s })),
    getSnapshot(clusterId, scenarioId) {
      const def = CLUSTERS.find((c) => c.cluster_id === clusterId);
      if (!def) throw new Error('unknown cluster_id ' + clusterId);
      const key = clusterId + '|' + scenarioId;
      if (!cache.has(key)) cache.set(key, Object.freeze(applyScenario(buildBaseSnapshot(def), scenarioId)));
      return cache.get(key);
    },
  });
}
