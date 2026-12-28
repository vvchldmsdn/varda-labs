<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Cairn Labs 작업 기준

## 목적과 시작

- 사용자가 원하는 기능과 경험을 구현하고, 발견한 관련 결함의 수정·재검증까지 주 Codex가 책임진다.
- 현재 요청과 기존 승인을 먼저 확인한다. repo root, branch/HEAD, diff와 관련 untracked 변경을 확인하고 기존 작업을 보존한다.
- 복잡한 변경은 관련 route → server query/writer → 공용 엔진 → UI까지 연결을 추적한다.
- 제품 계약은 [계약 안내](docs/agent-team/contracts.md), 실행·검증 명령은 [검증 명령](docs/agent-team/commands.md)에서 해당 영역만 읽는다.
- 설치된 라이브러리의 실제 문서·타입·코드와 최신 공식 문서를 근거로 구현한다. 과거 작업 기록을 현재 실행 상태로 간주하지 않는다.

## 작업 운영

- 문구·문서만 바꾸는 작은 작업은 주 Codex가 처리하고 관련 로컬 검사로 끝낸다.
- 사용자 동작, 데이터, 권한, 외부 자원에 영향을 주는 변경은 cairn-delivery 스킬을 사용한다.
- 다음 표에 해당하면 실제 하위 에이전트로 독립 검토를 맡긴다. 문서만 보고 가상의 여러 역할이 검토했다고 표현하지 않는다.
- 주 Codex는 총괄과 기본 구현자다. 별도 manager를 중복 생성하지 않는다. 큰 작업의 독립된 구현만 worker에 맡긴다.

| 변경 | 검토역 | 절차 |
| --- | --- | --- |
| 화면·폼·모달·탐색·공용 스타일 | cairn_ui_reviewer | cairn-ui-qa |
| 거래 CRUD·과거 정정·평가액·손익·환율·투자랩·시뮬레이션 | cairn_data_reviewer | cairn-data-check |
| 인증·권한·tenant·서버 입력·API/DAL·민감정보·보안 경계 | cairn_security_reviewer | 실제 호출 경로와 권한 증거 확인 |
| DB/provider 호출·polling·cache·batch·CI·배포·자원 수명·AI 반복 | cairn_cost_reviewer | 기존 명령·연결·사용량 근거 확인 |

- 여러 영역을 건드리면 필요한 검토역을 모두 사용하되, 동시 하위 에이전트는 최대 2개로 시작한다. 개별 역할을 항상 호출하지 않는다.
- 각 검토역에 요구사항, 담당 경계, 기준 diff, 관련 계약, 기존 검증 근거를 전달한다. 전체 대화나 모든 문서를 복제하지 않는다.
- 검토역 호출·조율은 주 Codex가 맡는다. worker는 맡은 구현과 검증 결과를 반환하고 별도 검토 조직을 만들지 않는다.
- 검토역은 파일을 수정하지 않고 근거를 반환한다. 검토역이 하위 검토역을 재귀적으로 만들지 않는다. 구현 파일의 쓰기 소유자는 하나로 정한다.
- 같은 검증을 같은 코드·환경에서 여러 역할이 중복 실행하지 않는다. 수정 뒤에는 영향받은 검증과 필요한 필수 게이트를 다시 확인한다.

- 검토만 요청된 작업에서는 수정·게시·배포하지 않는다. 설정 자체는 외부 작업이나 정기 실행의 승인이 아니다.

## 공통 불변조건

- owner/tenant/RLS와 계좌 경계를 보존한다. 클라이언트의 owner 지정값만으로 서버 권한을 결정하지 않는다.
- 실제 기록과 예시·연구 경로를 구분한다. 원가·가격·환율·결측을 지어내거나 null을 0으로 바꿔 통과시키지 않는다.
- 주문금액, 체결대금, 실제 결제·출금, 수수료·세금의 의미를 구분한다. 통화·수량·정밀도·기준일의 근거를 보존한다.
- 과거 정정은 후속 계산을 검증하지만 뒤의 원거래 사실을 임의로 바꾸지 않는다. 데이터 검증을 끄거나 임의 잔액을 넣어 오류를 숨기지 않는다.
- 저장 성공, 갱신 실패, 계산 대기, 빈 결과, 부분 결과, 오류를 구분한다. 최신 입력과 오래된 결과를 같은 계산처럼 보여주지 않는다.
- worktree나 localhost는 DB 격리를 보장하지 않는다. 명령의 script/import/env를 확인하고 외부 쓰기 여부를 판단한다.
- 비밀값·쿠키·인증 state·개인 원자료를 로그나 커밋에 넣지 않는다.

## 완료 기준

- 필수 사용자 동작 실패, 데이터 오류, 권한 결함은 수정·재검증 없이 완료 처리하지 않는다.
- 발견 사항은 결함 / 개선 제안 / 미검증으로 구분한다. 취향 문제와 무관한 기존 결함을 작업 범위의 무제한 확대 근거로 삼지 않는다.
- 같은 가설로 두 번 실패하면 가설·검증 방법을 바꾼다. 단순히 두 번 실패했다는 이유로 해결 책임을 사용자에게 넘기지 않는다.
- 실제 테스트 결과와 브라우저 관찰을 보고한다. skipped·mock·HTTP 200을 실제 사용자 여정 통과로 간주하지 않는다.
- 완료 보고는 변경된 결과, 핵심 검증, 남은 제한, 배포 여부를 설명한다. 코드 작성·검증·배포·배포 후 확인을 구분한다.
- 파일이나 설정을 만들었다는 이유로 정기 실행·자동 삭제·운영 배포가 활성화됐다고 말하지 않는다.

- 작업 종료 시 GitHub master와 기본 폴더의 커밋·변경 상태를 비교한다. 승인된 병합 후에는 기본 폴더의 master를 fast-forward하고 일치를 확인한다. 미병합 변경은 보존해 별도로 보고한다.

## Code Review Rules

- 세션 권한 및 계좌 범위 누락, 금액·통화·기준일·원가/null 혼동, 정정·중복 저장·cache 갱신 결함을 실제 경로로 확인한다.
- 변경한 화면의 모바일 스크롤, 입력 보존, 오류 회복, 뒤로가기와 필수 행동 접근을 확인한다.
- UI 변경마다 검토역은 같은 역할의 공통 요소 재사용과 상태별 피드백, 정보의 우선순위를 다른 화면과 대조한다. 각 진입점에서 시스템 뒤로가기와 화면 내 뒤로가기의 예상 도착지, 실제 도착지, 복원된 상태를 확인한다.
- 결함은 위치, 재현 조건, 기대/실제 결과와 근거를 포함한다. 검토자의 찬성 수는 검증 근거가 아니다.

## Cairn UI 디자인 작업

- UI 디자인·비평·개선 시 PRODUCT.md와 DESIGN.md를 먼저 읽고 .agents/skills/impeccable/SKILL.md를 사용한다. 기존 cairn-ui-qa와 검토역 규칙을 함께 적용한다. 비UI 작업은 제외한다.
- 검토만 요청받으면 critique로 개선 우선순위를 보고한다. 구현은 요청 범위에서 polish 후 실제 화면을 검증한다. 테스트와 운영을 구분한다.
- Impeccable 4.13.21 출처 https://github.com/pbakaus/impeccable/tree/6e7765487e0753ba4ac7fd9cd8af6b6086e7d78a/.agents/skills/impeccable . 업데이트는 명시적으로 요청할 때만 한다. 실행기가 없으면 두 가이드와 해당 reference 문서를 직접 읽고 자동 검사 미실행을 표시한다. 실제 계좌 데이터나 인증 자료를 외부 도구에 보내지 않는다.
