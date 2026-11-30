# 05. Multi-Cluster 확장 설계

## 이번 단계
Fleet UI와 Cluster 선택, 클러스터별 가상 시나리오를 구현한다. 별도 클러스터를 실제로 연결하지 않는다. 기존 v0.2는 공통 가상 토폴로지를 사용하며, 향후 독립적인 fixture로 확장한다.

## 미래 구조
```
Central Dashboard / API
         |
  Cluster Registry / Aggregation
    |          |          |
 Local A     Local B     Local C
 API/Prom    API/Prom    API/Prom
 Hubble      Goldmane    other adapters
```
Cluster별 독립 수집기 방식 권장. 중앙 직접 조회는 접근 가능한 초기 PoC의 대안. 완전 폐쇄망은 중앙 실시간 연결 불가; 로컬 화면 또는 허용된 파일 반출 방식. 중앙 관제 장애와 대상 클러스터 장애를 구분한다.

## 설계 제약
- 고정 cluster_id, object UID, observed_at, source를 모든 객체·지표·흐름에 포함.
- 동일 Pod IP, Service CIDR, Node/Namespace 이름 충돌 방지.
- Cluster Health와 Collector 연결 상태 및 마지막 수집 시각 독립 표시.
- 테넌트/권한 필터는 향후 서버에서 강제. UI 필터는 보안 경계 아님.
- 실제 Cross-cluster Flow는 관측 근거와 매칭이 있을 때만 표시.
- 전역 비교는 동일 단위, 시간 창, 데이터 수집 범위인 경우에만 수행. CNI별 Capability Matrix 필요.
- 완전한 멀티 클러스터 관제, 인증, 장기 저장 및 Replay는 후속 개발.
