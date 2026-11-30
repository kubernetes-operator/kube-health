// Leader election on a coordination.k8s.io/v1 Lease in the hub's own namespace (client-go style).
// - Expiry is judged on this process's own clock: a lease is expired when its record has not changed
//   for leaseDuration since *we* last saw it change (robust to clock skew between nodes).
// - Writes are compare-and-swap on resourceVersion; losing a race simply means "follower".
// - A leader that cannot renew for leaseDuration steps down on its own.
// - release() hands the lease over immediately on shutdown (rolling updates fail over in ~1 tick).
const micro = (d = new Date()) => d.toISOString().replace(/\.(\d{3})Z$/, '.$1000Z');

export function createLeaderElector({ api, ns, name, identity, durationSec = 15, renewSec = 5, onChange = () => {}, log = () => {} }) {
  const path = `/apis/coordination.k8s.io/v1/namespaces/${ns}/leases/${name}`;
  let leader = false;
  let holder = null;
  let observed = { key: null, at: 0 };
  let lastRenew = 0;
  let timer = null;
  let transitions = 0;
  let lastError = null;

  const set = (v) => { if (v !== leader) { leader = v; transitions++; log(`[leader] ${v ? 'acquired' : 'lost'} ${name} as ${identity}`); onChange(v); } };
  const spec = (prev, acquire) => ({
    holderIdentity: identity,
    leaseDurationSeconds: durationSec,
    acquireTime: acquire ? micro() : prev?.acquireTime ?? micro(),
    renewTime: micro(),
    leaseTransitions: (prev?.leaseTransitions ?? 0) + (acquire && prev && prev.holderIdentity !== identity ? 1 : 0),
  });

  async function tick() {
    const now = Date.now();
    try {
      let cur;
      try { cur = await api('GET', path); } catch (e) {
        if (e.status !== 404) throw e;
        await api('POST', `/apis/coordination.k8s.io/v1/namespaces/${ns}/leases`, { apiVersion: 'coordination.k8s.io/v1', kind: 'Lease', metadata: { name, labels: { 'app.kubernetes.io/part-of': 'kube-health' } }, spec: spec(null, true) });
        holder = identity; lastRenew = now; observed = { key: null, at: now }; lastError = null;
        return set(true);
      }
      const s = cur.spec || {};
      const key = `${s.holderIdentity}|${s.renewTime}`;
      if (key !== observed.key) observed = { key, at: now };
      holder = s.holderIdentity || null;
      const mine = s.holderIdentity === identity;
      const expired = !s.holderIdentity || now - observed.at > (s.leaseDurationSeconds || durationSec) * 1000;
      if (mine || expired) {
        try {
          await api('PUT', path, { ...cur, spec: spec(s, !mine) });
          holder = identity; lastRenew = now; lastError = null;
          return set(true);
        } catch (e) { if (e.status !== 409) throw e; return set(false); } // someone else won the race
      }
      lastError = null;
      set(false);
    } catch (e) {
      lastError = e.message;
      if (leader && now - lastRenew > durationSec * 1000) set(false); // cannot renew → step down
    }
  }

  return {
    start() { tick(); timer = setInterval(tick, renewSec * 1000); timer.unref?.(); return this; },
    tick,
    isLeader: () => leader,
    status: () => ({ enabled: true, lease: `${ns}/${name}`, identity, leader, holder, transitions, lastError }),
    async release() {
      clearInterval(timer);
      if (!leader) return;
      try {
        const cur = await api('GET', path);
        if (cur.spec?.holderIdentity === identity) await api('PUT', path, { ...cur, spec: { ...cur.spec, holderIdentity: null, renewTime: micro() } });
      } catch { /* best effort; the lease expires anyway */ }
      set(false);
    },
  };
}

/** Single replica / no Kubernetes: always the leader. */
export const soloLeader = () => ({ start() { return this; }, tick: async () => {}, isLeader: () => true, status: () => ({ enabled: false, leader: true }), release: async () => {} });
