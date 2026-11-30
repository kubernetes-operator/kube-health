# Kubernetes Health & Traffic Topology — app (v0.5, LIVE + DEMO · login · multi-cluster)

> v0.5: login (viewer/admin), admin page, multi-cluster collection (agent → hub push), Helm chart (`charts/kube-health`), ArgoCD ApplicationSet. Operations guide: [docs/06-operations.md](../docs/06-operations.md)

> **v0.4: shows real cluster data.** The in-cluster `health-api` collects from the Kubernetes API (read-only), Prometheus and the Hubble Relay flow stream, and displays the results.
> The original DEMO clusters (Production A/B, Development C) stay in place, labelled "DEMO", for validating the UI and the Multi-Cluster screen.

## LIVE data collection (v0.4)
```
Browser ─▶ Cloudflare ─▶ Gateway ─▶ health-api (playcehealth, Node.js, no npm dependencies)
                                      ├─ Kubernetes API   ServiceAccount + read-only ClusterRole (get/list/watch, no Secrets)
                                      │                   nodes·pods·services·endpointslices·pvc·pv·storageclasses·gateways·httproutes·ciliumnodes, leases(2)
                                      ├─ Prometheus       node-exporter, cAdvisor, CoreDNS, apiserver, kubelet volume stats (5-minute rate)
                                      └─ Hubble Relay     gRPC GetFlows follow stream (built-in http2 + minimal protobuf), 60-second rolling window
                                   ─▶ /api/v1/snapshot  (same contract shape as the DEMO data, collected every 15s, browser polls every 15s)
```
| Item | Source | Notes |
|---|---|---|
| Node Ready / pressure / version | Kubernetes API | Node Ready and CNI datapath are evaluated separately |
| Node CPU, memory, NIC | node-exporter | InternalIP ↔ instance mapping |
| Pod CPU, memory, RX/TX | cAdvisor | hostNetwork Pods share the node NIC, so their RX/TX is shown as "not attributable" |
| Pod-to-pod flows and drops | Hubble | **flows/s, not RPS**. Replies and duplicate observations excluded, drop reasons included |
| CoreDNS QPS, p95, SERVFAIL | CoreDNS metrics | Calling Pods come from Hubble UDP/TCP 53 |
| apiserver requests, p99, APF | apiserver metrics | Per instance. Active-active, so no leader |
| Scheduler/Controller leader | Lease holderIdentity | Independent of the etcd leader |
| PVC usage | kubelet volume stats | NFS reports a value for the whole shared filesystem, so it is never summed |
| **etcd** | — | Prometheus has no scrape target, so this is **not observed** (not treated as healthy) |
| **L7 requests (RPS), p95** | — | No L7 instrumentation, so this is **not observed** |

Local development (read-only sources via kubectl proxy and port-forward):
```bash
kubectl proxy --port=28001 &  kubectl -n kube-system port-forward svc/hubble-relay 24245:80 &
K8S_API=http://127.0.0.1:28001 \
PROM_URL=http://127.0.0.1:28001/api/v1/namespaces/monitoring/services/prometheus-stack-kube-prom-prometheus:9090/proxy \
HUBBLE_ADDR=http://127.0.0.1:24245 PORT=8080 node app/server/server.mjs
```

These are the new UI deliverables, built on the approved v0.1/v0.2 baseline (`mockup/`, `reference/`, which were not modified).
All data is **virtual DEMO data**. Nothing connects to the Kubernetes API, Prometheus, or a Collector.
**No external CDNs, remote fonts, or npm dependencies.** Plan: [docs/PLAN.md](docs/PLAN.md)

## Running
```bash
# from the project root (Node 18+ or Python 3)
node tests/lib/serve.mjs app 8081          # → http://127.0.0.1:8081/
# or
python3 -m http.server 8081 --bind 127.0.0.1 --directory app
```
Routes: `#/cluster/prod-a` · `#/namespace/prod-a/web` · `#/node/prod-a/w2` · `#/fleet`
(Opening the file directly via file:// is not supported because ES modules are blocked there. Use a local server.)

## Tests
```bash
node --test tests/unit/*.test.mjs                                   # 27 unit tests, no dependencies
PLAYWRIGHT_MODULE=/path/to/node_modules/playwright \
  node tests/e2e/run-e2e.mjs                                        # 17 browser E2E (A01–A16)
```
- E2E reuses an existing local Playwright and Chromium install and performs **no network install**. Every non-localhost request is blocked and logged.
- Results and screenshots go to `tests/e2e/output/` (`e2e-result.txt`, `*-1440x900.png`, `*-390x844.png`, `cluster-<scenario>.png`).

## Structure
```
index.html                 shell markup (CSP: self only)
src/main.js                bootstrap · rendering orchestration
src/shell/store.js         state + hash routing (route always carries cluster_id)
src/domain/                health/observation enums, metric display and aggregation rules
src/adapters/adapter.js    DataAdapter interface (swap point for a future live adapter)
src/adapters/contract.js   snapshot → contracts/topology.schema.json conversion
src/adapters/mock/         deterministic fixtures per cluster + scenario overlays
src/views/                 cluster / namespace / node / fleet view models (pure functions)
src/topology/              SVG renderer, particle animator (separate from data rendering)
src/components/            Inspector, Table
src/styles/app.css         approved CSS (verbatim) + extensions
deploy/                    Dockerfile, nginx.conf, k8s manifests, render.sh
```

## Data rules (as implemented)
- Every object, metric and edge carries `cluster_id` and a UID. Same-named objects in different clusters get different UIDs (A14).
- Health (healthy/degraded/critical/unknown) and observation state (observed/stale/not_observed/not_supported) are tracked separately.
- `0` (observed zero) · `N/A` (not computable) · `미관측` (not observed) · `미지원` (not supported) · `(stale)` are displayed distinctly.
- Particles appear only on **Observed** edges with traffic flowing. Declared relationships are static dashed lines. Inferred paths are grey dotted lines with no particles.
- Line width is scaled only within **the same category and the same unit**. RPS, QPS and Mb/s are never compared.
- Paths without evidence are not drawn (for example, Worker-01 has no observed egress, so no path).
- Scenarios are overlays on the snapshot. KPIs, edges, Inspector and tables all read the same snapshot, so they stay consistent.

## Scenario support by screen
| Scenario | Cluster | Namespace | Node |
|---|---|---|---|
| normal / cni / dns / etcd / vip | ✓ | ✓ | ✓ |
| storage | **disabled** (not defined in v0.1; banner shown if selected elsewhere) | ✓ | ✓ |
| stale (Collector delay, added) | ✓ | ✓ | ✓ |

Scenarios are stored **independently per cluster** (defaults: prod-a=normal, prod-b=cni, dev-c=dns).

## Deployment (v0.5)
Use the Helm chart with ArgoCD. See [docs/06-operations.md](../docs/06-operations.md) for details.
```bash
scripts/release.sh 0.5.0                                   # tests → image build/push
helm upgrade --install kube-health charts/kube-health -n playcehealth -f deploy/clusters/lab/values.yaml   # direct install
kubectl apply -f deploy/argocd/applicationset.yaml         # or have ArgoCD manage it
KH_USER=... KH_PASS=... PLAYWRIGHT_MODULE=... node tests/e2e/run-live-e2e.mjs https://health.studiobasa.com/
```
