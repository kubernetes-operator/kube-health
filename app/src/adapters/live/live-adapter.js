// LIVE adapter: polls the in-cluster health-api (same origin). Implements the DataAdapter shape
// (listClusters / getSnapshot) plus polling notifications. Returns null if no backend is reachable
// (e.g. static hosting) so the UI can fall back to DEMO data only.
export async function createLiveAdapter({ base = 'api/v1', interval = 15000, onUpdate = () => {}, onUnauthorized = () => {} } = {}) {
  const getJson = async (path, timeoutMs = 8000) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetch(`${base}/${path}`, { signal: ctl.signal, cache: 'no-store' });
      if (r.status === 401) { onUnauthorized(); throw Object.assign(new Error('login required'), { status: 401 }); }
      if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { status: r.status });
      return await r.json();
    } finally { clearTimeout(t); }
  };
  let clusters;
  try { clusters = await getJson('clusters', 4000); } catch { return null; }
  if (!Array.isArray(clusters) || !clusters.length) return null;

  const cache = new Map();
  const state = new Map(clusters.map((c) => [c.cluster_id, { error: null, failures: 0, fetchedAt: null }]));
  let meta = new Map(clusters.map((c) => [c.cluster_id, c]));

  async function poll(cid) {
    const st = state.get(cid);
    try {
      const snap = await getJson(`snapshot?cluster=${encodeURIComponent(cid)}`, 15000);
      cache.set(cid, Object.freeze(snap));
      Object.assign(st, { error: null, failures: 0, fetchedAt: Date.now() });
    } catch (e) {
      Object.assign(st, { error: e.status === 503 ? '수집 준비 중' : String(e.message || e), failures: st.failures + 1 });
    }
    onUpdate(cid);
  }
  async function tick() {
    // refresh registry (new agents appear without reload; staleness per cluster)
    try {
      const list = await getJson('clusters', 4000);
      for (const c of list) { if (!state.has(c.cluster_id)) { state.set(c.cluster_id, { error: null, failures: 0, fetchedAt: null }); clusters.push(c); } }
      meta = new Map(list.map((c) => [c.cluster_id, c]));
    } catch { /* keep previous list */ }
    await Promise.all(clusters.filter((c) => meta.has(c.cluster_id)).map((c) => poll(c.cluster_id)));
  }
  await tick();
  setInterval(() => { if (!document.hidden) tick(); }, interval);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });

  return {
    kind: 'live',
    listClusters: () => clusters.map((c) => ({ ...c, live: true, default_scenario: 'live' })),
    scenarios: () => [],
    getSnapshot: (cid) => cache.get(cid) ?? null,
    status: (cid) => ({ ...state.get(cid), ...(meta.get(cid) ? { stale: meta.get(cid).stale, lastSeen: meta.get(cid).lastSeen, source: meta.get(cid).source, registered: true } : { registered: false }) }),
    refresh: tick,
  };
}
