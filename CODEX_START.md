# Codex 최초 요청문

아래 내용을 프로젝트 루트에서 Codex에 입력한다.

---

이 프로젝트는 Kubernetes Health & Traffic Topology의 UI 개발 프로젝트다.
먼저 AGENTS.md, README.md, docs/ 전체, mockup/index.html, reference/의 기존 승인 화면과 contracts/fixtures를 검토해라.

이번 단계에서는 실제 Kubernetes 연결을 하지 않는다. 기존 v0.2 목업을 실행하고 화면 구성을 확인한 후, 동일한 디자인을 유지하며 유지보수 가능한 UI로 개발해라. Cluster Overview, Namespace Overview, Node Overview, Multi-Cluster Overview 4개 화면을 구현해야 한다. Multi-Cluster는 가상 데이터 기반 탐색까지만 구현하고 향후 확장 가능하도록 데이터 모델을 분리해라.

기준 HTML 및 스크린샷을 수정하지 마라. app/에 신규 개발 결과를 만들고, 기술 스택은 기존 요구사항을 충족하는 가장 단순한 방식으로 제안해라. React + TypeScript는 추천이지만 강제하지 않는다. 외부 CDN은 사용하지 말고 오프라인 반입 가능한 구성을 선택해라.

우선 다음 내용을 작성해라: (1) 기준 목업 기능 목록 (2) 컴포넌트 분리 계획 (3) 데이터 계약 및 Mock Adapter 계획 (4) 화면별 구현 순서 (5) 수동/자동 테스트 계획. 이후 기존 레이아웃을 유지하며 UI 개발을 진행해라. 기존과 다른 디자인이 필요할 때는 이유와 변경안을 먼저 보고해라.

실제 수집기, Prometheus 연동, Kubernetes API 연결, 설치 자동화는 하지 마라. 데이터가 없는 항목을 정상이나 0으로 만들어내지 마라. 모든 데이터는 DEMO 표시를 유지해라.

최종 결과에는 실행 명령, 파일 트리, 테스트 결과, 기준 화면과의 차이, 미구현 항목을 포함해라.

---
