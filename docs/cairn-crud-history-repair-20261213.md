# 거래와 과거 평가 반영 검증 절차

2026-12-13 기준. 확인 기준 커밋은 `349f14aef8b82814b3733f2ab20338d096398f62`이다. 이 문서는 코드 적용 절차를 설명하며 배포 확인서나 운영 데이터 변경 승인이 아니다. 예시는 격리 DB에 만든 합성 계좌를 사용한다.

## 기존 동작과 수정 범위

| 구간 | 원인과 변경 | 주요 파일 |
| --- | --- | --- |
| 요청과 원장 | 과거 거래 선택을 서버에서 처리한다. 중복은 기존 operationId와 요청 내용으로 판별하고 expectedSequence, owner lock, RLS, 기존 replay와 immutable revision을 계속 사용한다. 확정 거래를 무효화할 때 원본과 후속 거래 사실을 보존한다. 재계산 중 처음으로 매도 수량이 부족해지면 해당 거래를 알리고 쓰기 전에 중단한다. | `src/app/api/portfolio/ledger/route.ts`, `src/db/queries/native-portfolio-ledger.ts`, `src/lib/native-ledger-replay.ts`, `drizzle/0072_native_trade_commands.sql` |
| 조회와 정정 | 계좌, ID, 원장 sequence, 페이지 경계를 확인하고 수정된 행이나 무효화된 행의 후속 상태를 추적한다. 입력 중 원장이 바뀌면 초안을 유지한다. 응답이 유실된 요청에 대한 취소와 확정된 기록 무효화의 경로는 분리돼 있다. | `src/app/api/portfolio/ledger/records/route.ts`, `src/db/queries/native-ledger-records.ts`, `src/components/native-ledger-records.tsx` |
| 체결과 정산 | 원화 주문금액·체결수량·체결단가와 실제 결제를 따로 기록한다. 주문금액으로 실환율을 만들지 않는다. 비용 미확인·명시적 0·이미 반영한 비용을 구분한다. 정산 보완은 같은 거래의 정정으로 처리한다. 날짜만 아는 경우 증권사 체결일을 유지한다. 같은 날 순서가 결과를 바꿀 때만 확인한다. | `src/components/native-{trade-fields,trade-input,ledger-view}.*`, `src/components/cairn-v2/reused/native-*.tsx`, `src/lib/native-portfolio-ledger.ts` |
| 평가 재처리 | 거래가 먼저 커밋된 후 해당 계좌의 대기 작업을 깨운다. 기존 큐와 재시도 실행기, 스냅샷 보관, 다음 날 수익률 재계산, generation과 lease 확인을 재사용한다. 이른 영향일 이전을 보존한다. 정시 07시 직전 마감과 수집 지연으로 실제 수집 시각까지 포함하는 마감을 구분한다. | `src/lib/snapshots/{trade-repair,retry-runner,durable-work,holdings-revision-policy,holdings-revision-repair}.ts`, `drizzle/0073_holdings_cutoff_boundary.sql`, `vercel.json` |
| 상태와 오늘 변동 | 기존 오늘 변동 조회를 범위별로 확장했다. 오늘 기준과 과거 보류 상태를 함께 보고, 전량매도 계좌와 대기 작업도 유지한다. 일부 종목만 비교할 때 전체 합계로 해석하지 않도록 구분한다. | `src/db/queries/snapshot-progress.ts`, `src/app/api/portfolio/snapshot-progress/route.ts`, `src/components/trade-snapshot-status.tsx`, `src/components/today-movement.tsx`, `src/components/cairn-v2/{beta-shell,home-today,today-detail}.tsx` |
| 투자랩 | 계좌를 먼저 구분해 저장 근거를 검증한다. 유효한 행과 일별 구성 계좌가 모두 확인될 때만 합산한다. 저장 누적성과, 검증한 일간성과와 전략 비교 범위는 서로 독립적이다. 일반 수익률 필드가 비어도 검토 승인된 마감 성과를 확인한다. 기본 관측 구간과 명시한 비교 기간을 분리한다. | `src/db/queries/{account-history-review,investment-lab,investment-lab-scope-evidence,investment-lab-native-events}.ts`, `src/lib/investment-lab-{personal-history,cutoff}.ts`, `src/lib/cairn-v2/lab-service.ts`, `src/components/cairn-v2/beta-lab.tsx` |
| 시뮬레이션 | 개인 기록 90일·365일·전체, 시장 수익률 90·252·504개, 미래 63·126단계를 각각 선택한다. 시장 캘린더와 공통 가격·환율을 검증하고, 요청과 실제 공통 범위를 구분한다. 최신 원장과 보유 비중, 기간이 달라지면 과거 결과를 최신으로 재사용하지 않는다. 수량·출처·일시·금액이 검증된 수동 KRX 금현물은 기준 평가액을 고정해 분리하고 개인 자산 증감을 시장 가격 표본에 넣지 않는다. | `src/lib/cairn-v2/simulation-*.ts`, `src/db/queries/tenant-simulation-history.ts`, `packages/cairn-research-domain/src`, `src/lib/shared-domain`, `src/lib/simulation-path-*.ts`, `src/components/cairn-v2/{beta-simulation,simulation-period-summary}.tsx` |

## 배포 순서와 실행 확인

1. 격리된 복제본에서 대상 DB와 적용 이력을 확인한다. `drizzle/meta/_journal.json`과 실제 적용된 해시를 대조하고, 기존 0071까지 일치할 때 0072, 0073 순으로 새 마이그레이션을 적용한다. 새 파일을 기존 마이그레이션으로 대체하거나 이미 적용된 이력의 해시를 다시 쓰지 않는다.
2. 0072는 원장 revision의 유효 항목이 개시 행만 남는 경우를 지원하고 명령 검증 함수를 갱신한다. 0073은 기존 enqueue 함수의 시각 경계와 승인 이력 점수 제약을 갱신한다. 자동으로 기존 계좌를 일괄 정정하지 않는다. 반영 전 백업과 복구 지점을 확보하고 사용자별 권한, 배포 쓰기 차단 장치, 기존 호환 버전을 점검한다.
3. Preview에서 별도 DB와 합성 사용자만 지정한다. 앱은 기존 승인된 쓰기 설정과 `MARKET_CYCLE_CRON_WRITE_ENABLED=true`일 때 거래 커밋 후 `after`에서 해당 계좌 작업을 실행한다. 성공 응답과 평가 완료를 별도로 관측한다. 인증된 예약 실행기는 `/api/cron/snapshots/retry`를 인자 없이 호출한다. 기존 시세 수집은 한국 07시, 추가 복구 예약은 한국 08시 30분이다. 배포 플랫폼의 실행 시간과 실제 호출 기록을 확인한다. Preview에 예약 호출이 없으면 그 환경의 관리 인증으로 복구 경로를 한 번 호출한다.
4. DB에서 해당 소유자와 계좌에 속한 작업만 조회한다. 기준일·stage·revision별 status, attempts, generation, started_at, lease_until, next_attempt_at, finished_at, reason을 확인한다. 거래 영수증의 원장 revision과 날짜별 유효 revision을 대조한다. 수량·평가 합계와 `closing_performance`의 revision 및 결측 사유, 다음 날 수익률까지 확인한다. 상태 조회 GET은 작업을 실행하지 않는다.
5. 통지가 사라지면 다음 예약 호출이 미처리 작업을 회수한다. 중단 시 만료된 lease를 새 generation에서 인계한다. 기존 worker의 발행을 강제로 완료하지 않는다. 실패 횟수 소진, 증거 부족, 정합성 충돌은 구분한다. 실제 처리 한도와 대기 시간은 [재시도 절차](snapshot-retry-operations.md)를 따른다. 장기 작업은 실행 한도 안에서 여러 차례 처리하고 남은 작업 수를 확인한다.
6. 잘못된 발행 또는 호환성 문제가 생기면 신규 쓰기와 실행기를 일시 중지하고 아직 유효한 원본·보관본·원장 revision·큐를 보존한다. 읽기 호환성을 검증한 빌드로 전환한다. 수정한 코드로 날짜별 근거와 최신 revision을 다시 검증한 뒤 해당 계좌의 대상 작업만 복구하고 재개한다. 운영 원장 전체 UPDATE, 작업 일괄 완료, 원본 삭제는 복구 수단으로 쓰지 않는다.

## 승인된 과거 마감의 처리

`broker_account_review_close_v1`은 이미 저장된 성과의 정의를 식별한다. 이름만 허용하거나 이름을 없애면 서로 다른 수익률을 구별할 수 없다. 기존 검토 내역과 `canonical-close.ts`를 통해 승인 근거·계좌·일자·revision·제외 종목·평가액·성과 정의를 대조한다. 승인 기록은 366점 단위로 읽어 같은 발행 내에서 순서와 개수를 검증한다. 누락이나 중복은 그 범위의 미확인 사유로 남긴다.

- 변경 영향 이전의 검증된 구간은 계속 표시한다. 저장된 시세와 환율로 복원 가능한 일반 마감은 기존 worker가 재계산한다.
- 승인된 특수 마감의 변경 구간은 `canonical_close_revision_requires_review`로 보류한다. 감사용 원본과 승인 해시는 유지한다. 정정 전후 중 이른 시점부터 유효 원장을 재생하고 전일 경계·제외 종목·거래 순서·거래 원가·시세·환율·추정 여부·세그먼트별 성과 정의를 같은 revision에서 대조한다.
- 근거가 모두 맞으면 승인권자가 새 승인 자료와 해당 revision의 새 발행 해시를 만들고, 검토 reader와 canonical 검증에서 같은 결과가 나오는지 확인한 뒤 해당 날짜와 다음 날을 재검증한다. 근거가 없으면 수치와 승인을 만들지 않는다. 이 변경은 운영 승인 자료를 생성하거나 자동 재승인하는 도구를 포함하지 않는다.

## Preview에서 확인할 흐름

- 로그인한 격리 계좌에서 `/portfolio/ledger`와 `/beta`의 보유 종목 거래 창을 각각 연다. 기존 매수에 앞선 날짜, 소수점 수량과 단가, 별도 원화 주문금액으로 저장하고 기록에서 원본, 값을 바꾼 초안, 영향 시작일을 확인한다. 정산을 나중에 추가해도 보유 수량이 중복되지 않는지 확인한다.
- 동일 요청을 재전송한 뒤 기록 1건과 상태 1회만 반영되는지 확인한다. 별도 탭에서 같은 행을 정정한 뒤 이전 탭에서는 저장을 시도하고 충돌과 초안 보존을 확인한다. 100건을 넘기는 계좌에서는 이전 페이지의 ID로도 같은 검사를 한다.
- 이후 매도가 있는 매수를 무효화해 부족 수량의 최초 발생 거래와 전체 롤백을 확인한다. 모순이 없는 정정과 무효화에서는 유효 합계와 원본 보존을 함께 확인한다. 전량매도와 재매수, 07시 직전·정각, 같은 날 선후가 필요한 경우를 별도로 확인한다.
- `/today`, 베타 홈·종목별 변동·히스토리·거래 목록을 열어 오늘 대기와 과거 보류가 함께 표시되는지 본다. 완료 후 같은 계좌의 보유량·마감 평가·다음 날 수익률을 확인한다. 작업이 없는 계좌의 상태를 완료로 단정하지 않는다.
- 베타 투자랩 `/beta/investment-lab`에서 전체·계좌·그룹별로 관측 기간과 전략 비교 가능 기간을 대조한다. 전체/그룹을 볼 때 계좌별 누락을 합계에 넣지 않았는지 확인한다. 베타 시뮬레이션 `/beta/simulation`에서 개인 이력과 시장 자료, 미래 기간을 하나씩 바꾸고 자료가 부족한 조합에는 가능 구간이 표시되는지 본다. 거래 정정 후 기존 결과와 상세 경로의 재사용 여부를 확인한다.
- 모바일에서는 작은 높이와 키보드가 열린 상태에서 입력칸, 오류, 저장 버튼으로 스크롤하고 확인 화면에서 뒤로 이동한다. 기기별 키보드와 포커스는 실제 모바일 기기로도 확인한다. 실사용 계좌를 실험 대상으로 삼지 않는다.
