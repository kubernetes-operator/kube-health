// Multi-Cluster (Fleet) Overview — cluster cards + independent collection boundary.
// Cross-cluster traffic is never drawn (no evidence in demo data).
import { fmt, maxMetric, fmtTime } from '../domain/format.js';
import { healthLabel } from '../domain/model.js';
import { stat } from './common.js';

export function fleetView(snapshots, scenarioLabels) {
  const count = (h) => snapshots.filter((s) => s.cluster.health === h).length;
  const connected = snapshots.filter((s) => s.cluster.collector_state === 'connected').length;
  const stats = [
    stat('Clusters', String(snapshots.length), `LIVE ${snapshots.filter((s) => s.live).length} · DEMO ${snapshots.filter((s) => !s.live).length}`),
    stat('Healthy', String(count('healthy')), '정상'),
    stat('Degraded', String(count('degraded')), '경고', { health: count('degraded') ? 'degraded' : undefined }),
    stat('Critical', String(count('critical')), '장애', { health: count('critical') ? 'critical' : undefined }),
    stat('Unknown', String(count('unknown')), 'Collector 단절 · 판정 불가', { health: count('unknown') ? 'unknown' : undefined }),
    stat('Collector coverage', `${snapshots.filter((s) => s.live).length} LIVE / ${snapshots.filter((s) => !s.live).length} DEMO`, `connected ${connected}/${snapshots.length}`),
  ];

  const cards = snapshots.map((s) => {
    const E = s.entities;
    const c = s.cluster;
    if (s.live) {
      const nodes = Object.values(E).filter((e) => e.kind === 'Node');
      const ready = nodes.filter((n) => n.attrs['Node Ready'] === 'True').length;
      const top = s.signals.find((x) => x.health === 'critical' || x.health === 'degraded') ?? s.signals[0];
      return {
        cluster_id: c.cluster_id, live: true,
        kicker: `${c.cluster_id} / ${c.cni} · ${c.k8s_version} · LIVE`,
        name: c.name, health: c.health,
        lines: [
          ['Data', 'LIVE · K8s API · Prometheus · Hubble'],
          ['Node Ready', `${ready}/${nodes.length}`],
          ['Pods', `${c.totals.pods} · 문제 ${c.totals.badPods}`],
          ['Hubble flows', `${c.totals.flows.toFixed(1)} flows/s · drop ${c.totals.drops.toFixed(2)}/s`],
          ['DNS', fmt(E.dns.metrics.queries)],
          ['etcd WAL p99', fmt(E.etcd.metrics.wal_p99)],
          ['주요 신호', top ? `${healthLabel(top.health)} · ${top.target}` : 'N/A'],
          ['Collector', `${Object.values(c.sources).every((x) => x.ok) ? 'connected' : 'partial'} · ${fmtTime(c.observed_at)}`],
        ],
        collector: c.collector_state === 'connected' ? 'Synthetic / not connected' : 'Unknown / Stale',
        collectorLabel: 'health-api (in-cluster)',
      };
    }
    const nodes = Object.values(E).filter((e) => e.kind === 'Node');
    const ready = nodes.filter((n) => n.attrs['Node Ready'] === 'True').length;
    const wal = maxMetric(['et1', 'et2', 'et3'].map((id) => E[id].metrics.wal_p99), 'wal');
    const top = s.signals.find((x) => x.health !== 'healthy') ?? s.signals[0];
    const stale = c.collector_state !== 'connected';
    return {
      cluster_id: c.cluster_id,
      kicker: `${c.cluster_id} / ${c.cni} · ${c.k8s_version} · DEMO`,
      name: c.name,
      health: c.health,
      lines: [
        ['Scenario (demo)', scenarioLabels[s.scenario] ?? s.scenario],
        ['Node Ready', `${ready}/${nodes.length}` + (stale ? ' (stale)' : '')],
        ['Ingress', fmt(E.gateway.metrics.requests)],
        ['DNS', fmt(E.dns.metrics.queries)],
        ['etcd WAL p99', fmt(wal)],
        ['주요 신호', top ? `${healthLabel(top.health)} · ${top.target}` : 'N/A'],
        ['Collector', stale ? `Disconnected · last ${fmtTime(c.observed_at)}` : `Synthetic · ${fmtTime(c.observed_at)}`],
      ],
      collector: stale ? 'Unknown / Stale' : 'Synthetic / not connected',
    };
  });

  return {
    page: 'fleet',
    heading: 'Multi-Cluster Overview',
    subtitle: 'Fleet health / independent collectors / cluster drill-down',
    scopeTag: 'ALL CLUSTERS',
    stats,
    fleet: { cards },
    stamp: `${snapshots.filter((s) => s.live).length} LIVE + ${snapshots.filter((s) => !s.live).length} DEMO clusters · DEMO 클러스터 수치는 가상 데이터입니다`,
    footer: 'LIVE 카드는 이 클러스터의 health-api가 수집한 실측 데이터입니다. DEMO 카드는 다중 클러스터 화면 검증용 가상 데이터입니다. 클러스터 간 서비스 트래픽은 관측 근거가 없으므로 그리지 않습니다.',
  };
}
