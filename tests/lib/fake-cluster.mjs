// Synthetic Kubernetes API + Prometheus HTTP stub for integration tests (no real cluster data).
import http from 'node:http';

const ready = (s = 'True') => [{ type: 'Ready', status: s }];
const node = (name, role, ip) => ({ metadata: { name, uid: `u-${name}`, labels: role ? { ['node-role.kubernetes.io/' + role]: '' } : {} }, spec: {}, status: { conditions: ready(), addresses: [{ type: 'InternalIP', address: ip }], nodeInfo: { kubeletVersion: 'v1.34.0', containerRuntimeVersion: 'containerd://2.0' } } });
const pod = (ns, name, nodeName, ip, owner) => ({ metadata: { namespace: ns, name, uid: `u-${ns}-${name}`, ownerReferences: owner ? [owner] : [] }, spec: { nodeName, volumes: [] }, status: { phase: 'Running', podIP: ip, conditions: ready(), containerStatuses: [{ restartCount: 0, state: { running: {} } }] } });

export function fixture(prefix) {
  return {
    '/api/v1/nodes': [node(`${prefix}-cp`, 'control-plane', '10.9.0.1'), node(`${prefix}-wk`, null, '10.9.0.2')],
    '/api/v1/pods': [
      pod('kube-system', 'coredns-5d78c9869d-abcde', `${prefix}-wk`, '10.8.0.2', { kind: 'ReplicaSet', name: 'coredns-5d78c9869d' }),
      pod('app', 'web-5d78c9869d-fghij', `${prefix}-wk`, '10.8.0.3', { kind: 'ReplicaSet', name: 'web-5d78c9869d' }),
    ],
    '/api/v1/services': [], '/apis/discovery.k8s.io/v1/endpointslices': [], '/api/v1/persistentvolumeclaims': [], '/api/v1/persistentvolumes': [],
    '/apis/storage.k8s.io/v1/storageclasses': [], '/apis/gateway.networking.k8s.io/v1/gateways': [], '/apis/gateway.networking.k8s.io/v1/httproutes': [],
    '/api/v1/namespaces': [{ metadata: { name: 'kube-system' } }, { metadata: { name: 'app' } }], '/apis/cilium.io/v2/ciliumnodes': [],
  };
}

export function startFakeCluster(prefix = 'fake') {
  const fx = fixture(prefix);
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname.startsWith('/prom/api/v1/query')) {
      const q = u.searchParams.get('query') || '';
      if (q.includes('coredns_dns_requests_total')) return send({ status: 'success', data: { result: [{ metric: {}, value: [0, '7.5'] }] } });
      return send({ status: 'success', data: { result: [] } });
    }
    if (u.pathname === '/version') return send({ major: '1', minor: '34' });
    if (u.pathname.startsWith('/apis/coordination.k8s.io')) return send({ spec: { holderIdentity: `${prefix}-cp_x` } });
    if (u.pathname in fx) return send({ items: fx[u.pathname] });
    res.writeHead(404).end('{}');
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, url: `http://127.0.0.1:${server.address().port}` })));
}
