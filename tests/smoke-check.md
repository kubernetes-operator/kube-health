# 기준 목업 수동 Smoke Test

1. `python3 -m http.server 8080 --bind 127.0.0.1 --directory mockup` 실행 후 브라우저 열기.
2. Cluster Overview 첫 화면과 v0.1 PNG를 확인. 내부 시나리오 변경 및 필터, 구성요소 선택 확인.
3. Namespace Overview에서 web/api/kube-system을 선택. 각 토폴로지와 KPI, 표, Inspector 확인.
4. Node Overview에서 Worker-02 및 Control-Plane 01/02/03 선택. CNI 및 Leader 역할 표시 확인.
5. Namespace에서 Pod 선택 → Node 이동, Node에서 Pod 선택 → Namespace 이동 확인.
6. Multi-Cluster에서 Production A/B, Development C의 상태 및 상세 이동 확인.
7. CNI/DNS/etcd/VIP/Storage 시나리오 전환. Storage는 기존 Cluster 화면에 미지원임을 확인.
8. 필터 및 일시정지 버튼 동작 확인. 브라우저 콘솔 오류와 외부 네트워크 요청 여부 확인.
9. 실제 데이터가 아니라 DEMO로 표시되는지 확인.

신규 앱의 완료 판단은 docs/04-acceptance.md를 사용한다. 이 문서 자체는 자동 테스트 실행 결과가 아니다.
