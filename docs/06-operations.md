# 06. Operations: login, SSO, HA, multi-cluster, Helm, ArgoCD (v0.7)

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
| Passwords | scrypt hash plus per-user salt. Minimum 8 characters. Passwords are never stored in plain text |
| Sessions | HMAC-signed cookie. HttpOnly, SameSite=Strict, Secure, 12 hours. Changing a password or disabling an account revokes existing sessions |
| CSRF | State-changing API calls require the `x-kh-csrf` header together with the SameSite=Strict cookie |
| Brute force | Temporary lockout after 5 failures per IP and per user name (1 to 15 minutes), shared across hub replicas |
| SSO | Optional OIDC login (section 9). Built-in accounts stay available as break-glass unless `hub.localLogin=false` |
| Audit | Login, failed login, user/cluster/settings changes (latest 300 entries) |
| Storage | One Secret `kube-health-state` in the app namespace. The app has update rights on that one Secret only. The chart does not template it, so it never drifts from GitOps |

**Bootstrap (done by the operator).** The chart and the app never generate credentials.
```bash
kubectl -n playcehealth create secret generic kube-health-bootstrap \
  --from-literal=session-key="$(openssl rand -base64 48)" \
  --from-literal=admin-password='<at least 8 characters>'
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
- The repository is public, so ArgoCD needs no repository credentials. If it is made private again, the operator registers read-only credentials (Settings → Repositories, or `argocd repo add … --username <user> --password <read-only token>`).

## 6. Security notes
- Public exposure: the hub now requires a login. Adding Cloudflare Access / an IP allow list as well is still recommended.
- Agent tokens are stored only as hashes in the hub. Tokens are 256-bit random values. Rotate immediately if one leaks.
- Collection RBAC is read-only (get/list/watch on Nodes, Pods, Services, EndpointSlices, PVC/PV, StorageClasses, Gateway API, CiliumNode; get on two Leases). It does not read Secrets or ConfigMaps.
- The hub's state Role covers create on Secrets in its own namespace plus get/update limited to the state Secret only.

## 7. Limits (not implemented)
- Long-term history and trend graphs are not supported. Only the latest snapshot is kept (under consideration).
- Login lockout counters are shared between replicas best-effort (peer broadcast); a replica that restarts forgets them.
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

## 9. High availability (hub, v0.7)
Enable with `hub.replicas: 2` (the lab hub runs 2). Agents always run as 1 replica.

| Concern | How it works |
|---|---|
| Sessions | Stateless HMAC cookies signed with the shared `session-key` → any replica accepts them |
| State (users, clusters, services, settings, audit) | Still the one Secret `kube-health-state`. Every write is compare-and-swap on `resourceVersion`; on conflict the latest state is reloaded and the change re-applied. Each replica re-reads it every `hub.ha.stateRefreshSeconds` (5s), so changes and revocations (disable, password reset) reach all replicas within that time |
| Local collection | One replica is elected leader via Lease `<fullname>-leader` (15s lease, 5s renew, own-clock expiry). Only the leader queries the Kubernetes API / Prometheus; every replica keeps a Hubble stream open so a new leader already has a warm 60s flow window |
| Snapshots | The leader's snapshot and every agent push (which lands on whichever replica the Service picks) are replicated to the other replicas over the peer channel. A starting replica pulls the current snapshots from its peers |
| Peer channel | Port `hub.ha.peerPort` (8081), exposed only by the headless Service `<fullname>-peers` (not by the HTTPRoute/Ingress). Every request carries an HMAC derived from the session key, bound to method, path, time (±60s) and body hash |
| Updates / disruption | RollingUpdate (`maxUnavailable: 0`), PodDisruptionBudget `maxUnavailable: 1`, topology spread across nodes (ScheduleAnyway). On SIGTERM the leader releases the Lease so the other replica takes over within one renew tick (~5s); after a crash it takes up to ~15s |
| RBAC added | Role `<fullname>-leader`: create leases; get/update only the `<fullname>-leader` Lease, in the app namespace |

Checking: Admin → System shows which replica answered, whether it is the leader and who holds the lease, where its local snapshot came from, peer health, and state sync (last re-read, writes, conflict retries).
```bash
kubectl -n playcehealth get lease kube-health-ui-leader -o jsonpath='{.spec.holderIdentity}{"\n"}'
kubectl -n playcehealth get pods -l app.kubernetes.io/name=kube-health-ui -o wide
```

## 10. SSO (OIDC) — prepared, off by default
Authorization Code flow with PKCE (S256), `state` and `nonce`. ID tokens are verified against the IdP's JWKS (RS/PS/ES 256–512; `none`/HMAC rejected), with `iss`, `aud`/`azp`, `exp`/`iat` (60s skew) and `nonce` checks. Works on any replica (flow state is a sealed 10-minute cookie). Verified with a fake OIDC provider in the integration tests; not yet tried against a real IdP. Any provider with OIDC discovery should work.

**Access policy (deny by default).** Many IdPs let anyone sign in, so an account is admitted only by one of:
1. a group in `adminGroups` → admin, or in `viewerGroups` → viewer (re-applied on every login);
2. an SSO account already provisioned and enabled → its stored role (admins can change it in Admin → Users);
3. a verified e-mail in `allowedDomains` → new viewer.

Refused logins are audited (`login.sso.denied`). An SSO name that collides with a local account is refused. SSO accounts have no password (reset and change are hidden/refused); disabling one in Admin → Users blocks it.

**Setup.**
1. In the IdP, create a client (confidential recommended) with redirect URI `https://health.studiobasa.com/api/v1/auth/oidc/callback`, scopes `openid profile email`, and a `groups` claim in the ID token (Keycloak: "Group Membership" mapper, full path off).
2. The operator stores the client secret (skip for a public client):
   ```bash
   kubectl -n playcehealth create secret generic kube-health-oidc --from-literal=client-secret='<from the IdP>'
   ```
3. Values (e.g. in `deploy/clusters/lab/values.yaml`), then commit → ArgoCD:
   ```yaml
   hub:
     oidc:
       enabled: true
       issuerUrl: https://<idp>/realms/<realm>
       clientId: kube-health
       existingSecret: kube-health-oidc
       adminGroups: [<admin group>]
       viewerGroups: [<viewer group>]
       # allowedDomains: [example.com]
       label: SSO
   ```
   `redirectUrl` defaults to the first HTTPRoute/Ingress host. `localLogin: false` (SSO only) is allowed only with `adminGroups` set.
4. The login page then shows "SSO로 로그인" above the local form.

The hub must reach the IdP over HTTPS with a publicly trusted certificate. A private CA is not supported by the chart yet (it would need a CA volume plus `NODE_EXTRA_CA_CERTS`).

