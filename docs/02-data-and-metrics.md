# 02. 관측 지표 및 데이터 요구사항

이번 단계에서는 아래 값을 가상 데이터로 표현한다. 실제 Metric 존재 여부, 권한, Label, 버전별 지원은 후속 통합에서 확인한다.

| 영역 | 지표/출처 예시 | 제한 |
|---|---|---|
| Endpoint | EndpointSlice conditions.ready/serving/terminating, Pod UID | Ready는 실제 접근 성공 보장 아님 |
| L7 품질 | Gateway/Envoy/OTel/애플리케이션의 요청 counter, histogram, 오류율 | Endpoint별 귀속이 가능한 계측 필요 |
| Pod | kube-state-metrics, kubelet/cAdvisor CPU, memory, RX/TX | 네트워크 카운터와 요청량은 별개 |
| Storage | Pod.spec.volumes, PVC.spec.volumeName, PV.spec.storageClassName, kubelet_volume_stats_used_bytes | CSI 지원에 따라 용량, IOPS 및 지연 제한; NFS 디렉터리 사용량은 NAS 필요 |
| CNI | Hubble/Goldmane, CNI metrics, Active Probe, Node Exporter | CNI 버전/설정별 차이, L7와 bytes를 항상 얻을 수 없음 |
| CNI 제어 상태 | Policy verdict, IPAM, LB backend, CT/NAT map, routing, tunnel, MTU, host firewall | 별도 진단 어댑터 필요; 정책 차단은 장애와 다름 |
| DNS | coredns_dns_requests_total, coredns_dns_responses_total, coredns_dns_request_duration_seconds | 기본 CoreDNS 지표에 호출 Pod 없음; DNS Flow/로그 필요 |
| API | apiserver_request_total, apiserver_request_duration_seconds, apiserver_flowcontrol_current_inqueue_requests | verb/resource/instance별 집계, watch와 일반 요청 구분 |
| Leader | kube-system Lease holderIdentity, etcd_server_is_leader | 만료/갱신 시각 확인; apiserver는 단일 리더 없음 |
| etcd | etcd_server_has_leader, etcd_server_leader_changes_seen_total, etcd_disk_wal_fsync_duration_seconds, etcd_disk_backend_commit_duration_seconds, etcd_server_proposals_pending, etcd_network_peer_round_trip_time_seconds | quorum은 멤버십·연결·합의 근거와 함께 판단 |
| VIP | kube-vip/Keepalived, L4 API/SNMP/IPFIX, Gateway, Probe | 외부 장비 미연동 시 전체 경로 알 수 없음 |
| Egress | CNI/eBPF flows, NAT correlation, Egress Gateway | SNAT 이후 Pod 식별, 물리 경로, TLS 상세 제한 |

## 집계 및 상태
- Histogram은 bucket을 합산 후 quantile을 계산. 개별 p95 평균을 전체 p95로 표시하지 않는다. 'worst p95'는 최댓값임을 명시한다.
- 비율은 분모가 0이거나 미수집이면 N/A. rate는 counter reset을 고려한다. Source/Destination의 동일 관측을 이중 집계하지 않는다.
- Health: healthy/degraded/critical/unknown. Observation: observed/stale/not_observed/not_supported. 독립적으로 관리한다.
- UI 초기 임계값 예시: HTTP error 1%/5%, DNS SERVFAIL 1%/5%, etcd WAL p99 10/25ms. 공식 보장 값 아님; 지속 시간과 환경별 기준 필요.
- Quorum 상실/API 전체 장애 등 핵심 장애는 가중 평균보다 우선한다. 미수집은 정상 점수로 환산하지 않는다.
- 측정한 시각, 집계 창, 단위, source 및 metric 이름을 Inspector에 제공한다.

## 시간 범위 (후속 연동 기준)
Kubernetes Watch, Flow 집계 1~5초, Metrics 15~30초, Storage 60초, NAS 5~30분을 초기 후보로 한다. 실제 수집량/부하에 따라 조정한다. UI 렌더링 주기와 수집 주기를 분리한다.

## 구현 한계
완전한 패킷 재현, 미관측 물리 경로, TLS payload, 계측 없는 정확한 서비스 지연, 부하 테스트 없는 최대 성능 한계는 제공하지 않는다. 기존 목업의 모든 수치는 DEMO다.
