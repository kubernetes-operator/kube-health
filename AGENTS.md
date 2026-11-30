# AGENTS.md — Kubernetes Health Topology

## 목표 및 범위
- UI 우선. 가상 데이터로 Cluster / Namespace / Node / Multi-Cluster 화면을 구현한다.
- 사용자가 승인한 v0.1 Cluster Overview를 유지한다. v0.2의 탐색·상세 화면도 기준으로 삼는다.
- `mockup/`와 `reference/`는 읽기 전용 기준본으로 취급한다. 신규 구현은 `app/`, 신규 테스트는 `tests/`에 작성한다.
- 실제 클러스터 접속, kubectl 변경 명령, Collector 설치, 인증정보 요구, 외부 서비스 연결을 이번 범위에 추가하지 않는다.

## 디자인 규칙
- Draw.io 스타일의 무채색 직사각형, 그룹 경계, 얇은 연결선, 충분한 여백. 장애/경고만 의미 있는 색으로 강조한다.
- 모든 화면에 상단 네비게이션, 클러스터 선택, 범위 선택, KPI, 토폴로지, 상세 Inspector, 범례를 유지한다.
- 정상 흐름은 방향성 있는 입자, 트래픽량은 선 굵기, 지연은 텍스트 및 필요 시 느린 움직임. 논리 관계는 정적인 점선이다.
- RPS, QPS, Bytes/s, packets/s를 서로 비교하거나 합산하지 않는다. 동일 단위/집계 범위 내에서만 굵기를 스케일한다. 지연 애니메이션은 실측 패킷 속도가 아니다.
- `Unknown`, `Stale`, `Not Supported`, `Not Observed`를 정상 또는 0으로 치환하지 않는다. 근거 없는 실제 경로를 그리지 않는다.
- `prefers-reduced-motion`, 애니메이션 정지, 키보드 탐색, 상태 텍스트를 지원한다. 색상만으로 상태를 전달하지 않는다.
- 기존 기준 화면의 배치, 명칭, 정보량, 연결선 의미를 사용자 승인 없이 크게 변경하지 않는다.

## 데이터 규칙
- 모든 데이터는 cluster_id로 분리. 객체 식별은 cluster_id + UID를 원칙으로 한다. IP/이름만으로 다른 클러스터 객체를 연결하지 않는다.
- 관측 상태, 건강 상태, 데이터 출처, 관측 시각, 단위, 집계 구간을 분리한다.
- 실제 통신(Observed), 의존 관계(Declared), 추정 경로(Inferred)를 구분한다. 외부 장비 데이터가 없으면 VIP 전체 경로를 확정하지 않는다.
- API Server는 단일 리더가 없다. Scheduler, Controller Manager, etcd 리더는 별개다.
- StorageClass는 I/O 경로가 아니다. PVC 선언량과 실제 사용량/IOPS는 구분한다.
- 초기에는 fixtures/mock adapter만 사용. 향후 데이터 연동은 별도 인터페이스로 분리한다.

## 개발 절차
1. README, docs, 기준 HTML 및 PNG를 확인한다.
2. 변경 전 구현 계획과 변경 파일을 정리한다. 화면 변경이 필요하면 승인받는다.
3. 공통 Shell, 데이터 모델, KPI, SVG/Canvas topology, inspector, 필터를 구성한다.
4. Cluster 화면부터 기준본과 비교하고 Namespace, Node, Fleet 순서로 확장한다.
5. docs/04-acceptance.md 및 tests/smoke-check.md를 기준으로 검증한다.
6. 완료 결과, 변경 파일, 실제 테스트 결과, 미구현 사항, 실행법을 보고한다. 수행하지 않은 검증을 통과했다고 주장하지 않는다.

## 오프라인 및 보안
- 외부 CDN, 원격 폰트, 외부 이미지, 텔레메트리 의존 금지. 신규 패키지는 lockfile 및 오프라인 반입 목록으로 관리한다.
- 비밀값, 실제 고객 IP, kubeconfig는 커밋하지 않는다. 임의 문자열은 HTML로 삽입하지 않고 escape한다.
- 외부 네트워크가 필요한 설치는 먼저 사용자에게 의존성을 명시한다.
