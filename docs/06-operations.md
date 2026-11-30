# 06. Operations: login, multi-cluster, Helm, ArgoCD (v0.5)

## 1. Structure
```
            ┌───────────────────── Hub cluster (lab) ─────────────────────┐
 Browser ──▶│ Gateway ─▶ kube-health hub (UI · login · admin · aggregation) │◀── HTTPS push (per-cluster token)
            │             ├─ local collection: K8s API / Prometheus / Hubble │         ▲
            │             └─ state: Secret kube-health-state (app-owned)     │         │
            └──────────────────────────────────────────────────────────────┘         │
            ┌──────── Other cluster ────────┐                                         │
            │ kube-health agent (headless)  │── outbound only ────────────────────────┘
            │  K8s API / Prometheus / Hubble│
            └───────────────────────────────┘
```
- Both modes use the same image and chart. `mode: hub | agent`.
- An agent needs only outbound HTTPS. Clusters behind a firewall or NAT can join.
- The hub stores no remote kubeconfig.
- The hub shows any cluster whose last report is older than `agentStaleSeconds` (default 60s) as **Stale/Unknown** and never treats it as healthy.

## 2. Login and permissions
| Item | Implementation |
|---|---|
| Accounts | Built-in accounts, roles `viewer` (read-only) and `admin` (management) |
| Passwords | scrypt hash plus per-user salt. Minimum 12 characters. Passwords are never stored in plain text |
| Sessions | HMAC-signed cookie. HttpOnly, SameSite=Strict, Secure, 12 hours. Changing a password or disabling an account revokes existing sessions |
| CSRF | State-changing API calls require the `x-kh-csrf` header together with the SameSite=Strict cookie |
| Brute force | Temporary lockout after 5 failures from the same IP (1 to 15 minutes) |
| Audit | Login, failed login, user/cluster/settings changes (latest 300 entries) |
| Storage | One Secret `kube-health-state` in the app namespace. The app has update rights on that one Secret only. The chart does not template it, so it never drifts from GitOps |

**Bootstrap (done by the operator).** The chart and the app never generate credentials.
```bash
kubectl -n playcehealth create secret generic kube-health-bootstrap \
  --from-literal=session-key="$(openssl rand -base64 48)" \
  --from-literal=admin-password='<at least 12 characters>'
kubectl -n playcehealth rollout restart deploy/kube-health-ui
```
- If there are no users yet, an `admin` account is created from `admin-password`. Changing the Secret later does not alter existing accounts.
- If `session-key` changes, every session is invalidated.

**Admin page** (`#/admin`, admin role only):
- Add users, change roles, disable, reset passwords, delete. The last admin cannot be removed.
- Register clusters. The agent token is shown **only once**. Tokens can be rotated or removed.
- Internal IP masking: IPs appear as `192.168.x.x` in API responses.
- System status: data sources, store, Hubble stream. Audit log.

## 3. Connecting another cluster
1. In the hub, go to Admin → Clusters and register a `cluster_id`, then copy the token.
2. In the target cluster: `kubectl -n playcehealth create secret generic kube-health-agent --from-literal=token='<token>'`
3. Install the agent (Helm or ArgoCD, sections 4 and 5).
4. It appears in the hub's cluster selector and the Multi-Cluster screen within 15 seconds. Reload if it does not show up.

Requirements:
- The target cluster can reach the hub URL over HTTPS.
- Prometheus is available. Set its URL in `collect.prometheusUrl`.
- Cilium/Hubble is optional. Without it, set `hubbleAddr: ""` and flows are shown as "not observed".

## 4. Helm: image and chart distribution (recommended)
| Artifact | Location | Notes |
|---|---|---|
| Image | `registry.local.cloud:5000/playcehealth/kube-health-ui:<ver>` | Change with `image.repository`. Every target cluster must be able to pull it (otherwise use a mirror, Harbor replication, or a tar) |
| Chart | Git `charts/kube-health` | ArgoCD renders it straight from the repo, so no chart repository is needed |
| (optional) Chart OCI | `OCI=oci://<harbor>/kube-health scripts/release.sh <ver>` | For `helm install oci://...` without ArgoCD |
| (air-gap) | `AIRGAP=1 scripts/release.sh <ver>` → `dist/` | Image tar.gz + chart tgz + SHA256. On site: `docker load` → retag/push to the local registry → `helm install` |

Release: `scripts/release.sh 0.5.1` (tests → lint → build/push image) → update `image.tag` in `deploy/clusters/*/values.yaml` → commit and push → ArgoCD syncs automatically.

Direct Helm install (without ArgoCD):
```bash
# hub
helm upgrade --install kube-health charts/kube-health -n playcehealth --create-namespace -f deploy/clusters/lab/values.yaml
# agent
helm upgrade --install kube-health charts/kube-health -n playcehealth --create-namespace \
  --set mode=agent --set cluster.id=prod-b --set agent.hubUrl=https://health.studiobasa.com \
  --set collect.prometheusUrl=http://<prometheus>.monitoring.svc:9090
```

## 5. ArgoCD
- `deploy/argocd/applicationset.yaml`: for each `deploy/clusters/<name>/cluster.json` it creates an Application `kube-health-<name>`, with automatic sync, prune and selfHeal.
- The lab cluster is the hub (`deploy/clusters/lab`). Its resource names match the existing deployment (`kube-health-ui`), so it is adopted in place.
- Adding a cluster:
  1. `argocd cluster add <context>`
  2. Create `deploy/clusters/<name>/cluster.json` and `values.yaml` (see `deploy/examples/agent-values.yaml`).
  3. Create the agent token Secret in the target cluster.
  4. Commit and push.
- The repository is private, so ArgoCD needs repository credentials. **The operator registers these**, for example under Settings → Repositories, or with `argocd repo add https://github.com/kubernetes-operator/kube-health.git --username <user> --password <read-only token>`. A read-only token (fine-grained PAT, contents:read) or a deploy key is recommended.

## 6. Security notes
- Public exposure: the hub now requires a login. Adding Cloudflare Access / an IP allow list as well is still recommended.
- Agent tokens are stored only as hashes in the hub. Tokens are 256-bit random values. Rotate immediately if one leaks.
- Collection RBAC is read-only (get/list/watch on Nodes, Pods, Services, EndpointSlices, PVC/PV, StorageClasses, Gateway API, CiliumNode; get on two Leases). It does not read Secrets or ConfigMaps.
- The hub's state Role covers create on Secrets in its own namespace plus get/update limited to the state Secret only.

## 7. Limits (not implemented)
- Hub replicas = 1. Sessions and the flow window live in memory, so HA is not supported.
- OIDC/SSO is not implemented. The account model already separates roles, so it can be added later.
- Long-term history and replay are not supported. Only the latest snapshot is kept.
- The cluster selector refreshes on reload. New agents appear in the selector after a reload.

## 8. Service Overview (user-defined services)
- **Definition**: Admin → Services. Enter a name and owner, then pick the **(cluster, namespace)** pairs to group. Namespaces from different clusters can be mixed. The name alone is never used to merge objects across clusters.
- **Screen** (`#/service/<id>`): the top **vitals banner** shows a breathing cell emblem, an ECG waveform and six vital signs. Below it the KPIs repeat the same six signs. The topology shows entry points (HTTPRoute) → one zone per namespace → shared/external dependencies.
- **Vital signs** (all observed values, no weighted score):
  | Sign | Basis | Rule |
  |---|---|---|
  | Availability | Ready Endpoints / declared (Ready Pods when there is no Service) | Everything ready = healthy · some = warning · 0 = critical |
  | Stability | Problem Pods, Workloads with 0 ready | Workload down = critical, other problems = warning |
  | Connectivity | Hubble drop ratio and drop reasons | >1% warning · >5% critical. No Hubble = not observed |
  | Dependencies | Member clusters' CoreDNS, health of called Pods outside the service | Propagates at most as warning |
  | Activity | Flows into the service from outside it, flows/s | 0 shows as "no inflow", not as a failure |
  | Freshness | Collection age per member cluster | Over 60 seconds or no snapshot = unknown |
- **Overall**: known failures dominate. When freshness is unknown or no core signal is observed, the overall state is **unknown** (never treated as healthy).
- **Visual encoding**:
  - Beat and breathing speed reflect activity on a log scale. They are visual values, **not a real BPM or request count**.
  - Warning shows as an irregular rhythm with an amber section. Critical shows as a red flattened section. Unknown shows as a grey dotted line.
  - Pausing or prefers-reduced-motion stops all motion; the state text remains.
- History is not stored. The waveform shows the current state and does not represent a trend over time.
