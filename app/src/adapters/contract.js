// Convert internal snapshots to the proposed wire contract (contracts/topology.schema.json v0.2).
const NODE_KEYS = ['cluster_id', 'id', 'uid', 'kind', 'name', 'namespace', 'health', 'observation', 'source', 'observed_at'];
const EDGE_KEYS = ['cluster_id', 'id', 'source_id', 'destination_id', 'kind', 'evidence', 'health', 'observation', 'source', 'observed_at'];
const METRIC_KEYS = ['name', 'value', 'unit', 'source', 'observed_at', 'window_seconds', 'observation'];

const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));
const metrics = (m) => Object.values(m).map((x) => pick(x, METRIC_KEYS));

export function toContract(snapshots) {
  const list = [].concat(snapshots);
  return {
    schema_version: '0.2',
    demo: list.every((s) => s.demo),
    generated_at: list[0]?.generated_at,
    clusters: list.map((s) => ({
      cluster_id: s.cluster.cluster_id,
      name: s.cluster.name,
      cni: s.cluster.cni,
      health: s.cluster.health,
      collector_state: s.cluster.collector_state === 'connected' ? 'connected' : 'disconnected',
      observed_at: s.cluster.observed_at,
    })),
    nodes: list.flatMap((s) => Object.values(s.entities).map((e) => ({ ...pick(e, NODE_KEYS), metrics: metrics(e.metrics) }))),
    edges: list.flatMap((s) => Object.values(s.edges).map((e) => ({ ...pick(e, EDGE_KEYS), metrics: metrics(e.metrics) }))),
  };
}
