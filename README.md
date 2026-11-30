# Kubernetes Health & Traffic Topology — UI 개발 패키지 v0.2

## 목적
Kubernetes를 살아 움직이는 시스템으로 표현한다. 이번 개발 범위는 **출력(UI/UX), 화면 전환, 시각화, 가상 데이터 기반 동작**이다. 실제 Collector, Prometheus, Kubernetes API, 인증, 설치/배포는 후속 범위다.

## 시작하기
Python 3가 설치된 환경에서 실행한다. 외부 CDN 및 npm 설치 없이 기존 목업을 확인할 수 있다.

```bash
python3 -m http.server 8080 --bind 127.0.0.1 --directory mockup
```

브라우저: http://127.0.0.1:8080/ (또는 mockup/index.html 직접 열기). 다른 PC에서 접속하려면 SSH 포트포워딩을 권장한다.

```bash
ssh -L 8080:127.0.0.1:8080 USER@SERVER
```

## Codex 시작
프로젝트 루트에서 Codex를 실행하고 `CODEX_START.md`의 프롬프트를 입력한다. `AGENTS.md`는 작업 규칙, `docs/`는 설계 근거다. 기존 HTML은 승인된 기준본이므로 변경하지 않고 새 UI를 `app/`에 개발한다. 새 프레임워크 도입은 선택이며 기본 추천은 React + TypeScript, SVG/Canvas, 데이터 어댑터 방식이다. 의존성 도입 시 Air-gap 반입 가능성을 검토한다.

## 파일 구성
| 파일 | 용도 |
|---|---|
| AGENTS.md | 개발 에이전트 필수 지침 |
| CODEX_START.md | 최초 작업 요청문 |
| mockup/index.html | 통합 v0.2 기준 목업 (4개 화면, 단일 HTML) |
| reference/cluster-v01.html | 승인된 첫 화면 원본 |
| reference/screenshots/ | 화면별 시각적 기준 |
| docs/01-product-ui.md | 화면 요구사항, 탐색, 표현 규칙 |
| docs/02-data-and-metrics.md | 지표 출처 및 관측 한계 |
| docs/03-implementation-plan.md | UI 개발 순서와 범위 |
| docs/04-acceptance.md | 화면별 완료 조건 |
| docs/05-multicluster.md | 향후 확장 설계 |
| contracts/topology.schema.json | 제안된 공통 데이터 계약 |
| fixtures/topology.example.json | 데이터 계약 예시 (기존 HTML과 별개) |
| tests/smoke-check.md | 수동 브라우저 검증 절차 |
| SHA256SUMS | 배포 파일 무결성 확인 |

## 검증
```bash
sha256sum -c SHA256SUMS
```
기준 HTML은 자체 내장된 가상 데이터를 사용한다. JSON 계약 예시는 후속 리팩터링용으로, 기존 HTML에 연결되어 있지 않다. 실제 클러스터에서 검증된 지표나 결과는 포함하지 않는다.
