// DataAdapter interface. The UI depends only on this shape.
// A future live adapter (Kubernetes API / Prometheus / flow collector) must implement the same
// methods and return snapshots that pass contracts/topology.schema.json via toContract().
//
// interface DataAdapter {
//   readonly kind: 'mock' | string;
//   listClusters(): ClusterSummary[]            // {cluster_id, name, cni, k8s_version, default_scenario}
//   scenarios(): {id, label}[]                  // demo only; a live adapter returns []
//   getSnapshot(clusterId, scenarioId): Snapshot // isolated per cluster_id, never shared objects
// }
//
// Snapshot = { schema_version, demo, generated_at, scenario,
//              cluster: {cluster_id, name, cni, k8s_version, collector_state, observed_at, health, leaders, unobserved[]},
//              entities: {[id]: Entity}, edges: {[id]: Edge}, signals: [{health, target, text}] }

export function assertAdapter(a) {
  for (const k of ['listClusters', 'scenarios', 'getSnapshot']) {
    if (typeof a[k] !== 'function') throw new Error('DataAdapter missing ' + k);
  }
  return a;
}
