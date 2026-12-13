# Cairn 제품·데이터 계약 안내

## 기준을 읽는 법

현재 사용자 요청과 확정된 제품 결정, 해당 영역의 최신 계약을 확인한다. 구현 여부는 현재 코드와 테스트로 별도 확인한다.
승인된 개선안, 구현된 기능, 과거 아이디어, 완료 기록을 구분한다.
명세와 구현이 다르면 차이를 기록하고, 현재 구현에 맞추려고 명세를 몰래 바꾸지 않는다.

## 금융 데이터

- 원화 주문금액·체결수량·체결단가는 사용자의 소수점 거래 기본 입력 요구다.
- 주문금액은 최종 결제액·원가와 다를 수 있다. 불확정 원가/환율을 임의 값이나 0으로 확정하지 않는다.
- 날짜만 입력한 거래에 실제 체결 시각을 만들어 넣지 않는다. 같은 날 순서 정책과 정산 의미는 관련 계약을 따른다.
- 과거 정정에 따라 파생 수량·평가·손익·분석을 일관되게 갱신하되 원거래 사실은 보존한다.
- 소유자·계좌별 분리, 실제/가상, gross/net, null/0, 기준시점과 통화 구분을 지킨다.

## UI와 사용자 흐름

- 최신 승인된 디자인과 실제 토큰을 기준으로 한다. 오래된 팔레트·색·특정 날짜의 레이아웃을 새 전역 규칙에 고정하지 않는다.
- 사용자가 입력·저장·수정·취소·복귀를 완료할 수 있어야 한다. 작은 높이와 긴 모달도 끝까지 접근 가능해야 한다.
- 현재 선택과 계산에 적용된 조건을 구분한다. 미저장 값·계좌·기간·통화를 뜻하지 않게 잃지 않는다.
- 데이터 없음/부족/오류/부분 결과는 원인과 가능한 행동을 다르게 표현한다.

## 관련 기준 문서

[기존 개발 기준](../development-workflow.md)의 제품 결정과 아래 근거를 함께 확인한다. 과거 배포 기록은 현재 동작을 입증하지 않는다.

| 영역 | 근거와 적용 순서 |
| --- | --- |
| 구성·상호작용 | [화면 구성 보완](../design/presentation-composition-redesign.md)이 [시각·동작 기준](../design/visual-interaction-redesign.md)의 옛 배치를 대체한다. 핵심 결과와 다음 행동을 우선하고 스크롤을 허용한다. [layout](../../src/app/layout.tsx)의 CSS 순서와 [공통 스타일](../../src/app/globals.css), [presentation](../../src/app/presentation.css)과 [controls](../../src/app/controls.css), 해당 컴포넌트의 최종 미디어 규칙을 확인한다. 한국어·영어의 기능과 값은 같아야 한다. |
| 진입·회원 | [제품 중심 진입](../product-led-onboarding.md)을 옛 가입 절차보다 우선한다. [회원 활동](../member-activity.md)의 접근·보존 범위를 별도로 적용한다. |
| 거래·현금 | [입력 화면](../../src/components/cairn-v2/reused/native-ledger-view.tsx)과 [입력 정규화](../../src/components/native-trade-input.ts), [원장 엔진](../../src/lib/native-portfolio-ledger.ts)을 [결제·기준시각 계약](../native-trade-settlement-cutoff.md)에 대조한다. 현물 통화와 결제 통화, 주문 예산과 실제 출금, 수수료·세금 별도 보고와 미보고를 구분한다. 교차 통화 체결에서 증거 없는 적용환율·원가를 역산하지 않는다. 입력·저장 정밀도와 표시 반올림은 분리한다. |
| 정정·재시도 | [거래 신뢰성](../trade-daily-reliability.md), [복구](../../src/lib/trade-operation-recovery.ts), [재계산](../../src/lib/native-ledger-replay.ts)을 함께 확인한다. 최초 전송 전 operation ID를 보존하고 결과 불명 시 먼저 조회한다. 같은 요청의 중복·내용 충돌·동시 수정·부분 실패를 분리한다. create/update의 의미를 일치시키고 기존 동결·버전·같은 날 순서 정책을 지킨다. 가장 이른 영향 시점부터 계좌별로 재검산하고 부족 수량이나 기초 잔액을 만들지 않는다. 저장 성공과 파생 갱신 실패를 구분한다. |
| 오늘 변동·과거 | [오늘 기준](../today-movement-readonly-data-contract.md)과 [히스토리](../history-balance-readonly-design.md)는 초기 설명이다. [변동 계산](../../src/lib/portfolio-movement.ts)과 [실시간 평가](../../src/lib/history-live-valuation.ts), 위 결제 계약을 함께 읽는다. 07:00 KST 직전 상태가 기준이며 정각 이벤트는 다음 구간이다. 주문일·거래일·정산일·기록 시각·실제 수집 시각을 구분한다. 날짜 전용 내부 가중 시각은 체결 증거로 쓰지 않는다. 과거 원가와 당일 체결분의 기준을 보존한다. |
| 투자랩·시뮬레이션 | [반사실 비교](../investment-lab-historical-counterfactual-contract.md), [입력 권위 초안](../simulation-execution-input-authority-contract.md), [후속 승인 범위](../simulation-execution-input-authority-approval.md)를 대조한다. 논리 정책 승인만으로 실행·스키마 변경을 승인하지 않는다. 실제·가상과 최신 입력·기존 결과를 구분한다. 부분 결과는 해당 계산의 허용 정책, 포함 비중, 제외 이유와 revision을 확인한다. |
| 추가투입 | [정책 정리](../additional-contribution-policy-completion.md)와 [후속 보완](../multi-user-collection-and-contribution-adjustments.md)을 함께 확인한다. 연구 제안을 실행 정책으로 간주하지 않는다. |
| 세션·RLS | [인증 설계](../auth-and-tenant-model-design.md)와 [현 세션 경로](../../src/lib/auth/current-tenant-context.ts)를 대조하고 [쓰기 권한](../portfolio-mutation-and-provider-lease-authority.md)과 [트랜잭션](../../src/lib/portfolio-mutation-transaction.ts)을 확인한다. 서버가 확정한 owner·tenant·account로 조회와 쓰기를 제한한다. DTO의 owner나 숨긴 버튼은 권한 근거가 아니다. RLS 및 타 계좌 동일 종목 격리를 검증한다. |
| Neon·Vercel | [자원 수명 정책](../neon-branch-lifecycle.md)과 [실행 조건](../../.github/workflows/neon-branch-lifecycle.yml)을 함께 읽는다. Production·활성 PR·배포 연결·복구·고유 데이터 보호, 재개방과 최종 종료 후 유예를 재검증한다. 공급자 자체 만료와 workflow 삭제 조건은 별개다. 기존 승인·예약 상태는 실제 환경에서 확인한다. |

서버 읽기와 권한 검사는 Server Component와 DAL에서 처리하고 UI는 상호작용을 담당한다. 독립된 조회만 병렬화한다. UI에 원장 공식이나 provider 호출을 중복 구현하지 않는다. 검증 방법은 [명령 안내](commands.md)를 따른다.
