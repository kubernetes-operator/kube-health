// Persistent app state (users, registered clusters, settings, audit log).
// In-cluster: one Secret owned by the app (default name kube-health-state) in its own namespace.
// Dev/test: a local JSON file (STATE_FILE). The chart does not template this Secret (no GitOps drift).
import fs from 'node:fs';
import https from 'node:https';

const SA = '/var/run/secrets/kubernetes.io/serviceaccount';
const EMPTY = () => ({ version: 1, users: [], clusters: [], services: [], settings: { maskInternalIps: false }, audit: [] });

export function createStore({ secretName = process.env.STATE_SECRET || 'kube-health-state', file = process.env.STATE_FILE } = {}) {
  const inCluster = !file && fs.existsSync(SA + '/token');
  const ns = inCluster ? fs.readFileSync(SA + '/namespace', 'utf8').trim() : null;
  const agent = inCluster ? new https.Agent({ ca: fs.readFileSync(SA + '/ca.crt') }) : null;
  let state = EMPTY();
  let resourceVersion = null;
  let chain = Promise.resolve();

  function api(method, path, body) {
    return new Promise((resolve, reject) => {
      const data = body ? Buffer.from(JSON.stringify(body)) : null;
      const req = https.request(`https://kubernetes.default.svc${path}`, {
        method, agent,
        headers: { authorization: 'Bearer ' + fs.readFileSync(SA + '/token', 'utf8').trim(), accept: 'application/json', ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) },
      }, (res) => {
        const chunks = []; res.on('data', (c) => chunks.push(c));
        res.on('end', () => { const t = Buffer.concat(chunks).toString(); res.statusCode < 300 ? resolve(t ? JSON.parse(t) : {}) : reject(Object.assign(new Error(`k8s ${method} ${res.statusCode}`), { status: res.statusCode })); });
      });
      req.on('error', reject);
      req.end(data);
    });
  }
  const secretPath = () => `/api/v1/namespaces/${ns}/secrets/${secretName}`;

  async function load() {
    if (inCluster) {
      try {
        const s = await api('GET', secretPath());
        resourceVersion = s.metadata.resourceVersion;
        state = { ...EMPTY(), ...JSON.parse(Buffer.from(s.data?.['state.json'] || 'e30=', 'base64').toString()) };
      } catch (e) {
        if (e.status !== 404) throw e;
        const created = await api('POST', `/api/v1/namespaces/${ns}/secrets`, { apiVersion: 'v1', kind: 'Secret', metadata: { name: secretName, labels: { 'app.kubernetes.io/part-of': 'kube-health', 'app.kubernetes.io/managed-by': 'kube-health-app' } }, type: 'Opaque', data: { 'state.json': Buffer.from(JSON.stringify(EMPTY())).toString('base64') } });
        resourceVersion = created.metadata.resourceVersion;
        state = EMPTY();
      }
    } else if (file && fs.existsSync(file)) {
      state = { ...EMPTY(), ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    }
    return state;
  }

  async function persist() {
    const json = JSON.stringify(state);
    if (inCluster) {
      const s = await api('PUT', secretPath(), { apiVersion: 'v1', kind: 'Secret', metadata: { name: secretName, resourceVersion, labels: { 'app.kubernetes.io/part-of': 'kube-health', 'app.kubernetes.io/managed-by': 'kube-health-app' } }, type: 'Opaque', data: { 'state.json': Buffer.from(json).toString('base64') } });
      resourceVersion = s.metadata.resourceVersion;
    } else if (file) {
      fs.writeFileSync(file + '.tmp', json, { mode: 0o600 });
      fs.renameSync(file + '.tmp', file);
    }
  }

  return {
    load,
    get: () => state,
    backend: inCluster ? `secret/${ns}/${secretName}` : file ? `file:${file}` : 'memory (not persisted)',
    /** Serialized read-modify-write. fn mutates the state; returns its result. */
    update(fn) {
      const run = chain.then(async () => {
        const r = await fn(state);
        try { await persist(); } catch (e) {
          if (e.status === 409) { await load(); const r2 = await fn(state); await persist(); return r2; }
          throw e;
        }
        return r;
      });
      chain = run.catch(() => {});
      return run;
    },
  };
}
