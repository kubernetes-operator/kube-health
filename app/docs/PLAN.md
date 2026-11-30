# app/ 개발 계획 (v0.3 UI)

> 기준: AGENTS.md, CODEX_START.md, docs/01~05, mockup/index.html(v0.2), reference/cluster-v01.html(v0.1), reference/screenshots/*.png
> 기준본(mockup/, reference/)은 읽기 전용. 모든 결과물은 `app/`, 테스트는 `tests/`.

## 0. 기술 스택 결정
| 항목 | 선택 | 이유 |
|---|---|---|
| 언어/런타임 | 바닐라 ES Modules + SVG (빌드 없음) | 기준 HTML과 같은 렌더링 방식 → 시각 보존 용이. npm 의존성 0 → Air-gap 반입 목록이 필요 없음 |
| 상태/라우팅 | 해시 라우트 + 단일 store | `#/namespace/prod-a/web` 처럼 cluster_id를 URL에 유지 (A05) |
| 단위 테스트 | `node --test` (내장) | 신규 패키지 없음 |
| E2E/시각 검증 | 로컬에 이미 설치된 Playwright + chromium 캐시 | 신규 다운로드 없음. 경로는 `PLAYWRIGHT_MODULE` 환경변수로 지정 |
| 배포 | `nginx:alpine`(로컬 보유) 기반 정적 이미지, 비root 8080 | 외부 CDN/폰트 없음 |

React + TypeScript는 빌드 도구·패키지 반입이 필요하므로 이번 단계에선 채택하지 않음. 데이터 계약/어댑터/뷰모델을 분리해 두어 후속 전환 시 재사용 가능.

## 1. 기준 목업 기능 목록
| 화면 | 기능 |
|---|---|
| 공통(v0.2) | 상단 4메뉴, Cluster 선택, DEMO/OFFLINE 태그, 헤더(제목/부제/범위 태그), 대상 선택, 시나리오, 관측 계층 필터, 흐름 일시정지, KPI 6칸, 토폴로지+범례, Inspector, 하단 표 2개, 풋터 고지 |
| Cluster(v0.1) | 1240×750 고정 배치: 외부/VIP 4개, CONTROL PLANE/ETCD, SERVICE/DNS, NODE 01~03, STORAGE 영역. 시나리오 5종(normal/cni/dns/etcd/vip). 필터 8종(전체/Ingress/Egress/CNI/DNS/Control Plane/etcd/Storage). 입자 애니메이션(장애 경로는 55%에서 끊김), 노드 클릭/Enter → Inspector, Workload 표, Health signals 표 |
| Namespace | web/api/kube-system, Service→Pod→Worker CNI, 공유/외부 의존(CoreDNS, Cross-ns, External), Storage 선언 관계, kube-system 전용 토폴로지, Pod Inspector → Node 이동 |
| Node | Worker: NIC/CNI/kubelet/Pod/Peer/DNS/Egress/Storage. Control-Plane: API VIP/apiserver/scheduler/controller/etcd/peers/kubelet, 리더 표시, Pod → Namespace 이동 |
| Multi-Cluster | KPI, 클러스터 카드 3개(상태/Node Ready/Ingress/DNS/etcd/freshness), 카드 클릭 → Cluster, 독립 수집 경계 다이어그램 |
| 시나리오 | normal, cni, dns, etcd, vip, storage(상세 화면만) — Cluster별 독립 |

## 2. 컴포넌트 분리
```
app/
  index.html                 # 셸 마크업, 모듈 진입
  src/
    main.js                  # 부트스트랩: adapter → store → shell → view
    util/dom.js              # h(), svg(), esc() — 문자열 HTML 삽입 금지
    domain/model.js          # health/observation/evidence 열거형, 라벨, worst()
    domain/format.js         # 지표 표기(N/A·미관측·미지원·stale 구분), 집계 규칙
    adapters/adapter.js      # DataAdapter 인터페이스(후속 실데이터 어댑터 교체 지점)
    adapters/contract.js     # snapshot → contracts/topology.schema.json 형식 변환
    adapters/mock/template.js   # 클러스터별 결정론적 기본 토폴로지
    adapters/mock/scenarios.js  # 시나리오 오버레이(정상/cni/dns/etcd/vip/storage/stale)
    adapters/mock/mock-adapter.js
    shell/store.js           # 상태 + 해시 라우팅, 클러스터별 시나리오 보관 (상단 네비/클러스터 선택은 main.js)
    views/common.js          # 선 굵기 스케일(동일 단위 내), KPI 빌더
    views/cluster-view.js    # v0.1 배치를 데이터 기반으로 재현
    views/namespace-view.js
    views/node-view.js       # worker / control-plane 분기
    views/fleet-view.js
    components/page.js       # 헤더/툴바/KPI/워크스페이스/하단 표 레이아웃
    components/inspector.js
    components/table.js
    topology/renderer.js     # zones/edges/labels/nodes SVG
    topology/animator.js     # rAF 입자, 일시정지, reduced-motion, 화면 이탈 시 중단
    styles/app.css           # 기준 CSS 토큰 그대로 + 확장
  deploy/                    # Dockerfile, nginx.conf, k8s 매니페스트(playcehealth)
  docs/PLAN.md, README.md
tests/
  unit/*.test.mjs            # node --test
  e2e/run-e2e.mjs            # Playwright (로컬 설치본)
  lib/serve.mjs, lib/mini-schema.mjs
```

## 3. 데이터 계약 및 Mock Adapter
- 엔티티/엣지/지표는 `contracts/topology.schema.json`의 node/edge/metric 필드를 그대로 사용 (cluster_id, id, uid, kind, health, observation, source, observed_at, metrics[]).
- 지표: `{name, value, unit, source, observed_at, window_seconds, observation}`. not_observed/not_supported면 value=null.
- 엣지 evidence: observed / declared / inferred. 입자는 **observed + 값>0인 트래픽 지표가 있을 때만** 그린다.
- 시나리오는 기본 스냅샷 위 오버레이(패치). 뷰는 스냅샷만 읽으므로 KPI·연결선·Inspector·표가 같은 값을 사용 (A07).
- 클러스터별 fixture(prod-a/prod-b/dev-c)는 이름이 같아도 UID가 다르며 `cluster_id`로만 조회 (A14).
- `DataAdapter` 인터페이스: `listClusters()`, `getSnapshot(clusterId, scenario)`, `scenarios()`. 실데이터 어댑터는 같은 인터페이스로 후속 구현.
- `toContract(snapshot)` 출력이 스키마를 통과하는지 단위 테스트로 검증.

## 4. 화면별 구현 순서
1. 공통 셸 / store / 렌더러 / Inspector / 표
2. Cluster Overview — v0.1 좌표·경로·문구 이식 후 PNG와 비교
3. Namespace Overview (web, api, kube-system)
4. Node Overview (Worker-01~03, Control-Plane 01~03)
5. Multi-Cluster
6. 시나리오/필터/애니메이션/접근성 정리
7. 검증 → 배포 매니페스트

## 5. 테스트 계획
- 자동(단위): 지표 표기(0 vs N/A vs 미관측), worst p95=최댓값, 다른 단위 합산 금지, 클러스터 격리, 시나리오별 KPI/엔티티 일관성, 계약 스키마 적합성.
- 자동(E2E, chromium): 4메뉴, 클러스터 선택, NS 3종, Node 6종, NS↔Node 이동 cluster_id 유지, Fleet drill-down, 시나리오 5+1종, 필터, 일시정지, reduced-motion, 키보드, Storage 비활성, 콘솔 오류 0, 외부 요청 0, 1440×900/390×844 스크린샷.
- 수동: 기준 PNG와 동일 크기 스크린샷 비교(정지 상태), tests/smoke-check.md 절차.

## 6. 기준본과 의도된 차이 (승인 필요 시 보고)
- 같은 엔티티는 모든 화면에서 같은 상태로 표시 (예: NFS/NAS는 I/O 미수집이므로 Cluster 화면에서도 Unknown 점선 박스).
- Cluster 화면 시나리오 목록에서 Storage는 비활성(미지원 표기). 다른 화면에서 선택된 경우 안내 배너.
- 선 굵기는 고정값이 아니라 동일 단위/동일 계층 안에서 값으로 스케일.
- 데이터 없는 경로(예: Worker-01 Pod의 외부 Egress)는 그리지 않음.
- Multi-Cluster KPI에 Unknown 수를 추가(문서 D 요구), 카드에 CNI/버전·주요 신호·Collector 상태 추가.
- 데모 시나리오 `stale`(Collector 지연) 추가 — Unknown/Stale 표현 검증용(A12).
