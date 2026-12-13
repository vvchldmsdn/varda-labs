# Cairn Labs 개발 기준 자료

작업 절차와 검토역은 [루트 지침](../AGENTS.md), 제품 결정과 구현 근거는 [계약 안내](agent-team/contracts.md), 검증 선택은 [검증 명령](agent-team/commands.md)에서 확인한다. 아래 제품 기준과 배경 자료는 유지한다. 과거 기록으로 현재 예약이나 실행 결과를 판단하지 않는다.

## 기준 문서와 우선순위

| 작업 영역 | 먼저 읽을 기준 | 적용 범위와 주의점 |
| --- | --- | --- |
| 화면 구성 | [Presentation composition](design/presentation-composition-redesign.md) | 2026-10-31 보완 우선. 핵심 결과·다음 행동을 먼저 배치하고 자연스러운 스크롤을 허용한다. 글자·버튼을 줄여 한 viewport에 맞추는 옛 조건은 적용하지 않는다. |
| 색상·카드·동작 | [Visual interaction](design/visual-interaction-redesign.md) | 밝은 paper/ink, 절제된 주황 강조와 음수의 파랑, 필요한 곳의 완결된 시각화 카드. 이 문서의 옛 세로 배치는 위 구성 문서가 대체한다. |
| 실제 스타일 | [layout.tsx](../src/app/layout.tsx), [presentation.css](../src/app/presentation.css), [modern.css](../src/app/modern.css), [motion.css](../src/app/motion.css), [stage.css](../src/app/stage.css), [locale.css](../src/app/locale.css) | 토큰과 import 순서, 뒤의 미디어 규칙까지 확인한다. 문서에 있는 옛 색상값을 CSS 위에 덮어쓰지 않는다. |
| 신규 사용자 | [New-user experience](new-user-experience.md) | 수량·현재 보유자산으로 시작, 원가는 선택 입력, 실제 개인 기록과 공용 시장 이력 분리. 아래의 최신 모바일·반복 QA 보완을 함께 적용한다. |
| 오늘 변동·실시간 이력 | [Movement contract](today-movement-readonly-data-contract.md), [History contract](history-balance-readonly-design.md) | 과거 단계의 범위 제한은 현재 기능 목록이 아니다. 현재 연결은 [dashboard query](../src/db/queries/portfolio-dashboard.ts), [baseline](../src/lib/portfolio-dashboard-baseline.ts), [movement](../src/lib/portfolio-movement.ts), [live history](../src/lib/history-live-valuation.ts)와 해당 테스트에서 확인한다. |
| 추가투입 | [Policy completion](additional-contribution-policy-completion.md), [실행된 보완 정책](multi-user-collection-and-contribution-adjustments.md) | 기본 계산과 나중에 구현된 근거 신선도·가정 비교의 관계를 유지한다. [Adjustment policy](additional-contribution-adjustment-policy.md)의 연구 제안을 모두 구현된 기능으로 간주하지 않는다. |
| 투자 랩·시뮬레이션 | [Counterfactual contract](investment-lab-historical-counterfactual-contract.md), [Execution input authority](simulation-execution-input-authority-contract.md) | 실제와 가상의 비교·입력 권위를 먼저 확인하고, 변경하는 엔진이 참조하는 세부 계약만 추가로 읽는다. 투자 추천으로 해석하거나 결측을 가공해 채우지 않는다. |
| CRUD·다중 사용자·시세 수집 | [Mutation and lease authority](portfolio-mutation-and-provider-lease-authority.md), [실행된 수집 보완](multi-user-collection-and-contribution-adjustments.md) | 세션 owner, tenant/RLS, 원장·보유 lifecycle, 공유 수집·제한을 연결된 writer와 함께 확인한다. 옛 문서의 registry 개수·상태는 재확인이 필요하다. |

[Simple modern](design/simple-modern-redesign.md)은 첫 제안 기록이다. [Presentation system](design/presentation-system.md)의 cobalt/terracotta 팔레트도 현재 색상 기준이 아니다. 두 문서는 삭제하지 않되 최신 디자인을 되돌리는 근거로 사용하지 않는다. [Frontend route map](frontend-surface-route-map.md)과 [Price/snapshot pipeline](price-sync-and-snapshot-pipeline.md)의 옛 보호 방식·미구현/Cron 상태, 각 문서의 포트·브랜치·테스트 통과 수는 당시 기록이며 현재 실행 지침이 아니다.

### 후속 사용자 요청으로 보완된 기준

- 모바일은 데스크톱 장면을 축소해 끼워 넣지 않는다. 핵심 수치·다음 행동·간결한 목록을 먼저 보여주고 큰 그래프는 단순화하거나 상세 보기로 옮긴다. 필요한 스크롤은 허용한다. 데스크톱도 창 높이·확대 때문에 내용이 잘리면 접근 경로를 남긴다.
- 모달·날짜 선택창은 닫기/취소와 충분한 주변 공간을 확보한다. 배경 탭, Escape, 포커스 복귀와 내부 링크 이동을 확인한다. 모바일 Today의 종목 터치는 선택 요약을 바꾸고 그 요약에서 상세를 여는 흐름을 보존한다.
- 한국어·영어는 같은 계산과 기능을 제공한다. 긴 영어 문구, 작은 화면, 숫자·날짜·통화 표기가 레이아웃과 의미를 깨뜨리지 않아야 한다.
- 07:00 Asia/Seoul은 서비스 기록 경계다. 오늘 변동의 기준일·시세 기준 시각·조회 시각을 구분한다. 장 시작 전·휴장이라는 이유로 값을 강제로 0으로 만들지 않는다. 기준이 오래됐거나 없으면 그 이유를 표시한다. 오늘의 실시간 히트맵/평가액과 저장된 과거 기록은 구분하며 과거 원가를 현재 원가로 다시 쓰지 않는다.
- 기존에 요청된 반복 사용자 QA는 **4시간 간격**이며 기능·로직·UI·UX·디자인·성능을 함께 본다. `new-user-experience.md`의 six-hour 문구는 이전 기록이다. 기존 점검에 거래·계좌 시나리오를 **추가**하는 것이며 대체하지 않는다. 이 문서나 Skill 호출 자체는 예약을 만들거나 변경하거나 즉시 실행하지 않는다.

## 검증 명령의 실제 영향

[검증 명령과 실행 조건](agent-team/commands.md) 및 [설치와 확인](agent-team/setup.md)을 따른다. 인프라 정리에는 [Neon 브랜치 수명 주기](neon-branch-lifecycle.md)의 승인·보존 정책을 적용한다.
