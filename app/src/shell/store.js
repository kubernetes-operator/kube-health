// Application state + hash routing. cluster_id always travels with the route (A05).
//   #/cluster/<cid>   #/namespace/<cid>/<ns>   #/node/<cid>/<nodeId>   #/fleet
export const PAGES = ['cluster', 'namespace', 'node', 'fleet', 'admin', 'service'];

export function parseHash(hash) {
  const parts = String(hash || '').replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const page = PAGES.includes(parts[0]) ? parts[0] : 'cluster';
  const out = { page };
  if (page === 'service') { if (parts[1]) out.service = parts[1]; return out; }
  if (page !== 'fleet' && page !== 'admin' && parts[1]) out.cluster = parts[1];
  if (page === 'namespace' && parts[2]) out.ns = parts[2];
  if (page === 'node' && parts[2]) out.node = parts[2];
  return out;
}

export function toHash(st) {
  const e = encodeURIComponent;
  if (st.page === 'fleet') return '#/fleet';
  if (st.page === 'admin') return '#/admin';
  if (st.page === 'service') return st.service ? `#/service/${e(st.service)}` : '#/service';
  if (st.page === 'namespace') return `#/namespace/${e(st.cluster)}/${e(st.ns)}`;
  if (st.page === 'node') return `#/node/${e(st.cluster)}/${e(st.node)}`;
  return `#/cluster/${e(st.cluster)}`;
}

export function createStore({ clusters, reducedMotion }) {
  const listeners = new Set();
  const ids = clusters.map((c) => c.cluster_id);
  const state = {
    page: 'cluster',
    cluster: ids[0],
    ns: 'web',
    node: 'w2',
    filter: 'all',
    selected: null,
    paused: !!reducedMotion,
    // per-cluster scenario: independent per cluster (A06)
    scenarios: Object.fromEntries(clusters.map((c) => [c.cluster_id, c.default_scenario || 'normal'])),
  };
  const emit = () => listeners.forEach((fn) => fn(state));
  return {
    get: () => state,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    set(patch, { silent } = {}) {
      if (patch.cluster && !ids.includes(patch.cluster)) delete patch.cluster;
      Object.assign(state, patch);
      if (!silent) emit();
    },
    setScenario(cid, sc) { state.scenarios[cid] = sc; emit(); },
    /** Navigate: resets filter/selection, keeps cluster unless given. */
    go(route) {
      Object.assign(state, { filter: 'all', selected: null }, route);
      if (!ids.includes(state.cluster)) state.cluster = ids[0];
      emit();
    },
  };
}
