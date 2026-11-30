# 03. 구현 계획 (UI First)

| 단계 | 작업 | 결과 |
|---|---|---|
| 0 | 기준 HTML/PNG 실행·확인 | 승인 기준 보존, 변경 목록 |
| 1 | 공통 Shell, route/state, theme, KPI, Inspector | 네 화면 공통 구성 |
| 2 | Mock adapter, graph model, SVG/Canvas renderer | 렌더러와 데이터 분리 |
| 3 | Cluster Overview 이식 | v0.1 시각 기준 및 기능 보존 |
| 4 | Namespace / Worker / Control-Plane Node | 범위 전환, 상세 이동 |
| 5 | Fleet 화면 | 클러스터 선택·상태 격리, DEMO |
| 6 | 시나리오/필터/애니메이션 및 성능·접근성 | UI 동작 검증 |
| 7 | 검증, 실행 문서 및 오프라인 의존 목록 | UI 릴리스 후보 |

## 추천 컴포넌트 (프레임워크 미확정)
```
app/
  src/
    shell/             # 공통 네비게이션, 선택기
    views/             # Cluster, Namespace, Node, Fleet
    components/        # KPI, Table, Inspector, Legend, Filter
    topology/          # 그래프 모델, 레이아웃, edge, 애니메이션
    adapters/          # MockDataAdapter; 향후 실데이터 어댑터
    domain/            # scope, health, observation, metrics
    styles/            # 공통 CSS 토큰
  tests/
```
React + TypeScript는 선택지. SVG를 먼저 사용하고 노드 수/연결 수가 증가하면 Canvas 또는 그래프 라이브러리를 검토한다. 기존 목업은 iframe에 최초 화면을 내장한다. 이는 디자인 보존을 위한 프로토타입 선택이며 최종 구조는 공통 렌더러로 점진적으로 통합하되 시각적 회귀 검증을 선행한다.

## 범위 밖
Go Backend, Kubernetes API/Informer, Prometheus, Hubble/Goldmane, 실제 VIP/NAS, RBAC, 인증, Collector 설치, Helm 패키징, 과거 Replay는 다음 단계에서 별도 기획한다. 이번 작업에서 구현하지 않는다.

## 성능 원칙
- 전체 화면 갱신과 입자 애니메이션 분리. requestAnimationFrame 사용 시 화면 이탈 시 중단.
- 대규모 그래프는 Namespace/Workload 단위 집계 및 선택적 drill-down. 노드/edge 수 한도와 숨김 건수를 표시.
- 정지/감소 모션 설정 지원, 상태를 텍스트와 색상으로 제공.
- 데모 데이터 결정론적 생성, 외부 네트워크 없이 실행 가능.
