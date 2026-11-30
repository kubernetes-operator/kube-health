# 01. UI 요구사항

## 정보 구조
Multi-Cluster → Cluster → Namespace / Node → Pod / Endpoint / Flow Inspector. Cluster 화면이 기본 진입점이다. Fleet는 향후 다중 클러스터를 위한 전환 진입점이다. Namespace ↔ Node 이동 시 cluster_id 및 선택 컨텍스트를 유지한다.

## 공통 레이아웃
| 영역 | 내용 |
|---|---|
| 상단 | 4개 화면 메뉴, Cluster 선택, DEMO 표시 |
| KPI | 현재 범위의 건강 상태 및 핵심 지표, 단위/시각 |
| 제어 | Namespace/Node 선택, 시나리오, 흐름 필터, 일시정지 |
| 본문 | SVG/Canvas 토폴로지, 좌우/상하 의미 있는 그룹 구분 |
| Inspector | 선택 구성요소 상태, 지표, 출처, 의존 관계, 이동 링크 |
| 하단 | 세부 표, 관측 신호, 범례 |

## 화면별 요구사항
### A. Cluster Overview (승인된 v0.1 유지)
API VIP → Control-Plane(API Server, Scheduler, Controller) → etcd / Service VIP → Worker 진입(NodePort 또는 Gateway) → Service 및 Endpoint → Pod. CNI 노드 간 흐름, CoreDNS, Pod Egress, Storage 관계를 함께 표현한다. 실제 설치 방식에 따라 경로가 다르며 표준 경로 하나를 강제하지 않는다.

KPI: Health, Ingress RPS, DNS QPS, etcd WAL p99, Ready Endpoint/Node 등. 리더와 경고 상태를 표시. 기준 `reference/cluster-v01.html` 및 `reference/screenshots/cluster-v01.png`.

### B. Namespace Overview
선택 Namespace의 Workload, Pod, Service, EndpointSlice, PVC 및 외부 의존성을 표시. Ingress, Egress, 동일 Namespace 및 Cross-Namespace 흐름을 구분한다. CoreDNS, Control-Plane, etcd, PV/SC, Node는 공유 또는 외부 리소스로 표현. Pod Inspector에서 Node 화면으로 이동한다. 기본 예시: web, api, kube-system.

KPI: Health, Ready Endpoint, Ingress RPS, worst p95, DNS QPS, PVC 수. 하단에 Workload별 처리량/오류/리소스, PVC 관계, 이벤트. Quota, NetworkPolicy 상세 및 리소스 비교는 후속 UI 확장 항목.

### C. Node Overview
Worker: NIC, CNI, kubelet, Runtime, Pod, Peer Node, Egress, DNS, Storage를 그룹화. 관리 계층(kubelet/runtime)을 패킷이 통과하는 경로로 오인하지 않도록 논리 관계로 표시한다. Node Ready와 CNI 건강 상태는 별개다.
Control-Plane: API VIP, API Server, Scheduler/Controller 리더, etcd 멤버 상태 및 Raft 관계. 외부 etcd 또는 혼합 역할도 확장 가능하도록 모델링한다. Pod에서 Namespace로 이동 가능.
KPI: Node Ready, CNI Health, CPU/Memory, Drop, 요청량. OS 설정, MTU, rp_filter, CNI 버전/Digest, peer RTT, Node 비교는 후속 UI 항목이며 값 미수집 시 N/A.

### D. Multi-Cluster Overview
Cluster Health 요약, Healthy/Degraded/Critical/Unknown 수, CNI/버전, Ready Nodes, Ingress RPS, DNS QPS, etcd 지연, 주요 신호, Collector 신선도. Cluster 선택 시 해당 Cluster 화면으로 이동. 예시 Production A, Production B, Development C. 클러스터 간 네트워크 연결은 증거가 있을 때만 그린다.

## 8개 원요구사항 추적
| ID | 요구사항 | 주 화면 |
|---|---|---|
| R1 | Endpoint별 서비스 속도, 요청량, Workload 사용량 | Cluster, Namespace, Node |
| R2 | Workload–PVC–PV–SC–Backend 관계 | Cluster, Namespace, Node |
| R3 | CNI 상태, 노드별 흐름 및 정책/드롭 | Cluster, Node, Namespace |
| R4 | CoreDNS 이용 주체와 번잡도 | Cluster, Namespace, Node |
| R5 | Control-Plane별 리더, 자원 및 API 호출 | Cluster, Node |
| R6 | etcd 리더, 디스크·복제 성능 | Cluster, Node, Fleet |
| R7 | API/Service VIP Ingress 및 경로 | Cluster, Namespace, Node |
| R8 | Pod Egress, 트래픽량 및 노드별 흐름 | Cluster, Namespace, Node |

## 시각적 문법
| 요소 | 의미 |
|---|---|
| 실선+방향성 입자 | 관측된 트래픽을 시간 창으로 집계한 표현 |
| 선 굵기 | 같은 단위 안에서 처리량의 상대적인 크기 |
| 정적 점선 | 선언된 구성·소유·스토리지 관계 |
| 별도 점선/라벨 Inferred | 추정 경로, 실측 아님 |
| 황색 | 성능 저하 |
| 적색 | 관측된 실패 |
| 회색/Unknown | 데이터 부재/수집 실패 |
| LEADER 텍스트 | 구성요소별 현재 리더 |

색상: 배경 #f5f6f8, 텍스트 #20272e, 경계 #d9dfe4, 일반 연결 #6d7c88, 경고 #a36b18, 장애 #b23e37. 기존 HTML의 CSS를 우선 기준으로 사용한다. 입자 수·속도는 실제 패킷 수·속도가 아니라 제한된 시각화 값이다. 필터로 숨겨진 흐름을 0으로 표현하지 않는다.

## 데모 시나리오
normal, cni (Worker-02 장애), dns (CoreDNS 부하), etcd (WAL 지연), vip (Service VIP 장애), storage (상세 화면 스토리지 장애). v0.1 및 v0.2의 Cluster 화면은 storage 시나리오를 지원하지 않으므로 표시를 명시한다. 후속 UI에서는 지원 범위를 화면별로 정의하고, 지원하지 않는 시나리오는 비활성화한다.
