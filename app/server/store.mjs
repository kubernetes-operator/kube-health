// Persistent app state (users, registered clusters, services, settings, audit log).
// In-cluster: one Secret owned by the app (default name kube-health-state) in its own namespace.
// Dev/test: a local JSON file (STATE_FILE). The chart does not template this Secret (no GitOps drift).
//
// Safe for several hub replicas:
// - every write is compare-and-swap (Secret resourceVersion / file revision under a lock file);
//   on conflict the latest state is reloaded and the mutation is re-applied to it (up to 6 tries);
// - mutations run on a copy, so a failed write never leaves this process with unsaved state;
// - each replica re-reads the state every STATE_REFRESH_SECONDS (default 5) so changes made through
//   another replica (users, password resets, services, settings) show up within that interval.
import fs from 'node:fs';
import { inClusterApi } from './kube.mjs';

const EMPTY = () => ({ version: 1, users: [], clusters: [], services: [], settings: { maskInternalIps: false }, audit: [] });
const LABELS = { 'app.kubernetes.io/part-of': 'kube-health', 'app.kubernetes.io/managed-by': 'kube-health-app' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const conflict = () => Object.assign(new Error('state conflict'), { status: 409 });

export function createStore({
  secretName = process.env.STATE_SECRET || 'kube-health-state',
  file = process.env.STATE_FILE,
  kube = file ? null : inClusterApi(),
  refreshMs = Number(process.env.STATE_REFRESH_SECONDS || 5) * 1000,
} = {}) {
  let state = EMPTY();
  let rev = null; // Secret resourceVersion, or file revision number
  let chain = Promise.resolve();
  let loaded = false;
  let lastRefresh = null;
  let timer = null;
  const stats = { writes: 0, conflicts: 0, refreshes: 0, refreshErrors: 0 };

  const secretPath = () => `/api/v1/namespaces/${kube.ns}/secrets/${secretName}`;
  const parse = (txt) => ({ ...EMPTY(), ...JSON.parse(txt) });

  // ---- file backend with a lock file (several local processes in tests share one file)
  async function withLock(fn) {
    const lock = file + '.lock';
    for (let i = 0; ; i++) {
      try { fs.closeSync(fs.openSync(lock, 'wx', 0o600)); break; } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        try { if (Date.now() - fs.statSync(lock).mtimeMs > 10000) fs.rmSync(lock, { force: true }); } catch { /* raced */ }
        if (i > 200) throw new Error('state lock timeout');
        await sleep(10);
      }
    }
    try { return await fn(); } finally { fs.rmSync(lock, { force: true }); }
  }
  const readFile = () => {
    if (!fs.existsSync(file)) return { st: EMPTY(), r: 0 };
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const r = raw._rev ?? 0; delete raw._rev;
    return { st: { ...EMPTY(), ...raw }, r };
  };

  async function fetchLatest() {
    if (kube) {
      try {
        const s = await kube.api('GET', secretPath());
        return { st: parse(Buffer.from(s.data?.['state.json'] || 'e30=', 'base64').toString()), r: s.metadata.resourceVersion };
      } catch (e) {
        if (e.status !== 404) throw e;
        const created = await kube.api('POST', `/api/v1/namespaces/${kube.ns}/secrets`, { apiVersion: 'v1', kind: 'Secret', metadata: { name: secretName, labels: LABELS }, type: 'Opaque', data: { 'state.json': Buffer.from(JSON.stringify(EMPTY())).toString('base64') } })
          .catch(async (e2) => { if (e2.status === 409) return kube.api('GET', secretPath()); throw e2; }); // another replica created it first
        return { st: created.data?.['state.json'] ? parse(Buffer.from(created.data['state.json'], 'base64').toString()) : EMPTY(), r: created.metadata.resourceVersion };
      }
    }
    if (file) return readFile();
    return { st: state, r: rev };
  }

  async function write(next) {
    const json = JSON.stringify(next);
    if (kube) {
      try {
        const s = await kube.api('PUT', secretPath(), { apiVersion: 'v1', kind: 'Secret', metadata: { name: secretName, resourceVersion: rev, labels: LABELS }, type: 'Opaque', data: { 'state.json': Buffer.from(json).toString('base64') } });
        return s.metadata.resourceVersion;
      } catch (e) { if (e.status === 409) throw conflict(); throw e; }
    }
    if (file) {
      return withLock(async () => {
        const cur = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8'))._rev ?? 0) : 0;
        if (cur !== (rev ?? 0)) throw conflict();
        fs.writeFileSync(file + '.tmp', JSON.stringify({ ...next, _rev: cur + 1 }), { mode: 0o600 });
        fs.renameSync(file + '.tmp', file);
        return cur + 1;
      });
    }
    return null; // memory only
  }

  async function load() {
    const { st, r } = await fetchLatest();
    state = st; rev = r; loaded = true; lastRefresh = Date.now();
    return state;
  }

  function serialize(fn) {
    const run = chain.then(fn);
    chain = run.catch(() => {});
    return run;
  }

  async function refreshOnce() {
    if (!kube && !file) return;
    try {
      const { st, r } = await fetchLatest();
      if (r !== rev) { state = st; rev = r; stats.refreshes++; }
      lastRefresh = Date.now();
    } catch { stats.refreshErrors++; }
  }

  return {
    load,
    get: () => state,
    loaded: () => loaded,
    backend: kube ? `secret/${kube.ns}/${secretName}` : file ? `file:${file}` : 'memory (not persisted)',
    status: () => ({ backend: kube ? 'secret' : file ? 'file' : 'memory', revision: rev, lastRefresh: lastRefresh ? new Date(lastRefresh).toISOString() : null, ...stats }),
    /** Start periodic re-reads (other replicas' writes). */
    watch() { if (!timer && refreshMs > 0) { timer = setInterval(() => serialize(refreshOnce), refreshMs); timer.unref(); } return this; },
    stop() { clearInterval(timer); timer = null; },
    refresh: () => serialize(refreshOnce),
    /**
     * Serialized compare-and-swap read-modify-write. fn(draft) mutates a copy and may throw
     * (e.g. {status: 409}) to abort. On a write conflict the latest state is loaded and fn re-applied.
     */
    update(fn) {
      return serialize(async () => {
        for (let attempt = 0; ; attempt++) {
          const draft = structuredClone(state);
          const result = await fn(draft);
          try {
            const r = await write(draft);
            state = draft; rev = r; stats.writes++;
            return result;
          } catch (e) {
            if (e.status !== 409 || attempt >= 5) throw e;
            stats.conflicts++;
            await sleep(20 + Math.random() * 80 * (attempt + 1));
            const latest = await fetchLatest();
            state = latest.st; rev = latest.r;
          }
        }
      });
    },
  };
}
