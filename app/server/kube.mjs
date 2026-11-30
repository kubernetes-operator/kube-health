// Minimal in-cluster Kubernetes API client for the hub's own objects (state Secret, leader Lease).
// The collector uses sources.mjs (GET only); this one also writes, and only to resources the chart's
// namespaced Roles allow. The ServiceAccount token is re-read on every call and never logged.
import fs from 'node:fs';
import https from 'node:https';

const SA = '/var/run/secrets/kubernetes.io/serviceaccount';

export function inClusterApi() {
  if (!fs.existsSync(SA + '/token')) return null;
  const ns = fs.readFileSync(SA + '/namespace', 'utf8').trim();
  const agent = new https.Agent({ ca: fs.readFileSync(SA + '/ca.crt'), keepAlive: true });
  function api(method, path, body) {
    return new Promise((resolve, reject) => {
      const data = body ? Buffer.from(JSON.stringify(body)) : null;
      const req = https.request(`https://kubernetes.default.svc${path}`, {
        method, agent, timeout: 10000,
        headers: { authorization: 'Bearer ' + fs.readFileSync(SA + '/token', 'utf8').trim(), accept: 'application/json', ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) },
      }, (res) => {
        const chunks = []; res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const t = Buffer.concat(chunks).toString();
          if (res.statusCode < 300) return resolve(t ? JSON.parse(t) : {});
          reject(Object.assign(new Error(`k8s ${method} ${path.replace(/\/[^/]+$/, '/…')} ${res.statusCode}`), { status: res.statusCode }));
        });
      });
      req.on('timeout', () => req.destroy(new Error('k8s api timeout')));
      req.on('error', reject);
      req.end(data);
    });
  }
  return { api, ns };
}
