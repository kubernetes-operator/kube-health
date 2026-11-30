// Read-only data source clients: Kubernetes API (GET only) and Prometheus (instant queries).
import fs from 'node:fs';
import https from 'node:https';
import http from 'node:http';

const SA = '/var/run/secrets/kubernetes.io/serviceaccount';

export function k8sClient() {
  const inCluster = !process.env.K8S_API && fs.existsSync(SA + '/token');
  const base = process.env.K8S_API || 'https://kubernetes.default.svc';
  const agent = inCluster ? new https.Agent({ ca: fs.readFileSync(SA + '/ca.crt'), keepAlive: true }) : undefined;
  return async function get(path) {
    const headers = { accept: 'application/json' };
    // token is re-read every call (projected tokens rotate); never logged or returned
    if (inCluster) headers.authorization = 'Bearer ' + fs.readFileSync(SA + '/token', 'utf8').trim();
    return getJson(base + path, { headers, agent });
  };
}

export function promClient() {
  const base = process.env.PROM_URL || 'http://prometheus-stack-kube-prom-prometheus.monitoring.svc:9090';
  return async function query(q) {
    const r = await getJson(`${base}/api/v1/query?query=${encodeURIComponent(q)}`, {});
    if (r.status !== 'success') throw new Error('prometheus: ' + (r.error || 'query failed'));
    return r.data.result.map((x) => ({ labels: x.metric, value: Number(x.value[1]) }));
  };
}

function getJson(url, { headers = {}, agent } = {}) {
  const mod = url.startsWith('https') ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.get(url, { headers, agent, timeout: 15000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode >= 400) return reject(new Error(`HTTP ${res.statusCode} ${url.replace(/\?.*/, '')}`));
        try { resolve(JSON.parse(body)); } catch (e) { reject(new Error('invalid JSON from ' + url.replace(/\?.*/, ''))); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout ' + url.replace(/\?.*/, ''))));
    req.on('error', reject);
  });
}
