# 04. 완료 및 검증 기준

아래는 **신규 UI 구현의 목표**이며 기존 HTML이 모든 기준을 충족한다는 의미가 아니다.

| ID | 완료 기준 |
|---|---|
| A01 | Cluster 기본 화면이 승인 v0.1과 동일한 핵심 배치/정보/흐름을 보존 |
| A02 | 4개 메뉴 전환, 현재 범위와 Cluster 선택이 명확 |
| A03 | Namespace web/api/kube-system 전환 및 해당 Pod/외부 의존 관계 표시 |
| A04 | Worker 및 Control-Plane 선택 시 역할별 다른 토폴로지와 독립 Health |
| A05 | Namespace → Node 및 Node → Namespace 이동 시 cluster_id 유지 |
| A06 | Fleet의 Cluster 선택 및 drill-down; Cluster별 시나리오 독립 |
| A07 | 정상/CNI/DNS/etcd/VIP 시나리오에 맞춰 KPI, 연결선, Inspector, 표 일관 변경 |
| A08 | Storage 시나리오 미지원 화면에서 명확한 안내 또는 비활성화 |
| A09 | Ingress/Egress/CNI/DNS/Storage/Control/Internal 필터 정상 작동 |
| A10 | 흐름 일시정지/재개, reduced-motion, 키보드 접근, 범례 |
| A11 | 논리 관계는 정적 점선, 추정 경로는 표시, 지표별 단위와 시각 명시 |
| A12 | Unknown/Stale/Not Supported/Not Observed 및 0의 구별 |
| A13 | Endpoint 품질/스토리지/CNI/DNS/리더/etcd/VIP/Egress 요구사항 추적 가능 |
| A14 | 동명의 Node/Pod가 다른 클러스터에 존재해도 데이터 혼합 없음 |
| A15 | 화면 크기 1440×900 및 390×844에서 메뉴와 상세 정보 접근 가능; 그래프 가로 스크롤 허용 |
| A16 | 네트워크 차단 시 데모 실행; 외부 CDN/원격 폰트/텔레메트리 없음 |
| A17 | 신규 앱 빌드/테스트 실행법과 실제 테스트 결과 기록, 미구현 기능 명시 |

## 회귀 테스트
기준 PNG와 동일한 화면 크기로 비교한다. 텍스트 줄바꿈, 연결선 중첩, 그룹 경계, 잘림, 상태 강조 및 Inspector 정보량을 확인한다. 애니메이션 비교는 정지 상태에서 수행한다. 픽셀 일치 자체보다 승인된 시각적 구조 유지가 목적이다.
