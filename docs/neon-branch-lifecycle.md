# Cairn Labs Neon 브랜치 수명 주기

## 공급자 정책

- **Vercel-Managed** 환경은 마지막 관련 Preview 배포가 제거될 때 Neon 브랜치를 정리한다. 먼저 연결 유형과 현재 보존 규칙을 확인한다. Preview에 적용할 수 있는 7일 옵션은 활성 Git 브랜치, 사용자 도메인, Custom Environment, Release QA, 복구 후 DB 연결을 검증한 뒤 승인받아 별도로 적용한다. Production 보존 설정은 이 작업 범위 밖이다. [Neon 통합 정리](https://neon.com/docs/guides/vercel-branch-cleanup) · [Vercel 보존 정책](https://vercel.com/docs/deployment-retention)
- **Neon-Managed** 환경은 통합의 자동 정리 옵션이 Git 브랜치 병합·삭제를 감지해 다음 Preview 배포에 반응할 수 있다. 이 동작에는 Cairn의 48시간 보장이나 데이터 보존 검토가 없다. 연결을 확인하더라도 PR 병합 직후 Git 브랜치 삭제와 자동 정리를 함께 켜기 전에 두 동작의 연쇄 효과를 검토한다. [Neon-Managed 통합](https://neon.com/docs/guides/neon-managed-vercel-integration)
- Preview용 DB와 시세·Cron·거래 환경의 기존 격리를 유지한다. 현재 Preview 빌드는 DB 대상 검증, Drizzle 적용, 적용 후 확인 순으로 진행하고, 격리된 Release Preview는 별도의 RLS·마이그레이션 확인을 거친다. 이 절차와 별개로 정리 워크플로는 제어 평면 API만 호출한다.

## 운영 절차

1. **조회 준비.** GitHub Actions의 `master` 전용 `neon-lifecycle-read` 환경에 다음 두 OAuth 액세스 토큰을 저장한다. Neon은 대상 프로젝트에 한정된 read-only, `secrets=none`, Projects·Branches·Endpoints만 승인하고 `NEON_LIFECYCLE_MCP_READ_TOKEN`에 저장한다. Vercel은 연결된 팀, 프로젝트, 배포, alias, Production·Preview 등 환경변수 메타데이터를 볼 수 있는 읽기 권한만 승인하고 `VERCEL_LIFECYCLE_OAUTH_READ_TOKEN`에 저장한다. 두 토큰이 만료되면 새 토큰을 등록하고 재실행한다. 자동 갱신을 구성하기 전까지 만료된 자격 증명은 조회 미완료로 처리한다. 채팅과 리포트에 토큰이나 DSN을 복사하지 않는다. [Neon MCP 권한](https://neon.com/docs/ai/neon-mcp-server) · [Vercel OAuth 권한](https://vercel.com/docs/sign-in-with-vercel/scopes-and-permissions)
2. **읽기 전용 조회.** Node 24에서 `node --no-warnings scripts/neon-branch-lifecycle.mjs --mode AUDIT --usage`를 실행한다. Neon MCP는 정책에 등록된 프로젝트만 조회한다. MCP 응답에 다음 페이지가 있거나 계층과 컴퓨트 소유 관계가 불완전하면 조회 미완료로 처리한다. 조직 전체 사용량은 별도의 운영 조회에서 확인한다. OAuth 대신 REST를 쓰는 경우 조회와 적용 환경에 각각 `NEON_LIFECYCLE_READ_TOKEN`, `VERCEL_LIFECYCLE_READ_TOKEN`을 등록한다. 같은 공급자의 두 방식을 함께 설정하면 OAuth가 우선한다. Neon 프로젝트 키에는 쓰기 권한도 있으므로 조직 전체 키를 사용하지 않고 조회와 삭제 키를 분리한다. REST도 지정된 Neon 프로젝트만 조회한다. `output/neon-lifecycle/report.json`은 로컬에서 확인한다. GitHub 저장소가 공개이므로 Actions Summary에는 개수와 표준 상태만 남긴다.
3. **기준 등록.** 저장소 정책 [neon-branch-lifecycle.json](neon-branch-lifecycle.json)에 확인한 ID만 추가한다. 활성 상태를 확인해야 하는 ID는 retainedBranches에 넣는다. 없어진 복구 환경은 protectedBranches와 protectedNames에 남겨 다시 나타나더라도 삭제하지 않는다. 실제 Vercel Production DB ID와 연결된 Neon endpoint가 기존 Production DB guard의 고정 지문과 일치해야 한다. Vercel 환경 fingerprint는 감사 결과에서 읽으며, 해당 시점의 모든 Production·Preview·Development·Custom Environment 및 기타 프로젝트의 참조를 사람이 확인한 뒤 등록한다. 민감한 환경값은 Vercel에서 확인하고 보고서에는 브랜치 ID만 기록한다. 알려진 Release QA, 마이그레이션, 복구와 프로젝트 외부 참조는 보호 목록에 등록한다. 조회 범위에 누락된 프로젝트나 전용 서비스의 DB 연결은 관리자가 확인해야 한다.
4. **정리 기록 확인.** 브랜치 생성 출처, 정확한 PR head SHA, 실제 연결 배포 ID, 고유 데이터가 없거나 백업을 확인한 검토 자료를 교차 확인한다. 이름·Git ref 또는 미사용 기간만 확인한 브랜치는 `REVIEW_REQUIRED`로 둔다. DB의 쓰기량이나 구조, 컴퓨트 활동이 바뀌면 다시 검토한다. Preview가 아직 배포 목록에 남아 있으면 복원 가능 여부를 포함해 보존한다. 정상 Preview의 반복 생성·정리는 통합 기능을 우선 사용한다.
5. **최초 승인.** `node --no-warnings scripts/neon-branch-lifecycle.mjs --usage`는 기본 `DRY_RUN`이다. 후보를 다시 조회해 `would_delete`를 기록한다. 이 결과를 검토하고 명시적 승인 후, `master`의 보호된 GitHub Actions 환경에서 수동 `APPLY`를 실행한다. 한 번에 최대 3개다. 적용 후 Neon 브랜치·컴퓨트, Production alias와 로그인·계좌 읽기, 유지된 Preview 연결을 다시 확인한다. DELETE가 접수되어도 제거 완료는 후속 조회로 확인한다.
6. **정기 운영.** PR 종료·재오픈에서 읽기 작업을 실행하고 매일 04시 17분 KST에 전체를 다시 검사한다. 마지막 종료 시각과 신규 연결·배포 자료를 재검증해 최소 48시간을 계산한다. 정기 APPLY는 최초 결과 확인과 별도 승인을 받은 뒤에만 켠다. 정책과 이벤트는 GitHub 기본 브랜치에서 읽는다.

## 2026-12-29 검토 범위

- 운영 endpoint와 기본 브랜치, Vercel 운영 호스트 지문, 환경 메타데이터 61건을 대조했다. 운영 도메인이 READY Production과 연결되지 않거나 환경 설정이 달라지면 적용을 중단한다. #261 복구 환경은 현재 목록에 없어 재생성 보호 대상으로 유지한다. #282 QA, #283 미완료 작업, #292 진행 중 PR 및 별도 QA 프로젝트는 제외한다.
- `preview-activity-20261229-pr-번호`는 #284~291의 병합된 PR의 head SHA와 Preview 배포 ID, 기본 제공 별칭, 컴퓨트 활동 및 DB 분기 이후 변경 검토를 가리킨다. 검토 전 마지막 컴퓨트 활동은 12월 16일 KST였다. 각 DB의 테이블 통계 81개에서 인증 설정과 마이그레이션 외 쓰기 흔적이 없고, 시각을 확인한 67개에서 분기 이후 행이 발견되지 않았다. 접근 기록 확인 범위에는 한계가 있고 이 검토는 데이터 백업을 제공하지 않는다. 해당 8개의 미리보기 배포 30건을 폐기한 뒤 연동된 DB가 모두 제거된 것을 확인했다. 이 기록은 해당 ID에만 적용된다.
- Vercel 배포 폐기는 정기 작업에서 수행하지 않는다. 폐기 후 남은 DB 중 검토 기록이 일치하는 경우에만 정리한다. 브랜치 이름이나 오래된 활동 시각만으로 새 자동 삭제 권한을 부여하지 않는다. 기존 배포가 남았거나 추가 활동이 있으면 다시 검토한다.
- 모든 적용 실행은 먼저 별도 조회 환경에서 DRY_RUN을 통과해야 한다. 필수 조회 실패 또는 재검증 중단은 실패로 보고한다. 비용 통계는 필요할 때 별도 조회한다.

## 정책 필드

| 위치 | 등록할 값 |
| --- | --- |
| `projects[]` | Neon `id`, `productionBranches`, `protectedBranches`, `retainedBranches`. 가격을 확인했다면 `includedBranches`, `usdPerExtraBranchMonth`. 격리된 전용 테스트 프로젝트에만 `scratchParentId`를 등록하고 보호 목록에 넣는다. |
| `vercelProjects[]` | `id`, 필요한 `teamId`, `integration`의 `vercel-managed`, `neon-managed`, `manual`, `unverified` 중 하나, 실제 `productionBranch`, 환경 메타데이터 `envFingerprint`. 누락되거나 바뀐 연결은 APPLY를 차단한다. |
| `records[]` | `projectId`, `branchId`, `branchName`, `parentId`, `createdAt`, 공급자의 `creationSource`, 확인 시점 `reviewedAt`, 관측한 `writtenBytes`, `disposable: true`, 내부 검토 기록 ID `evidence`. |
| Preview 기록 | `origin: "preview"`, 정확한 `gitRef`, `pr`, `headSha`, `vercelProjectId`, 연결된 `deploymentIds`. 같은 ref의 다른 열린 PR과 새로 생긴 배포도 검증한다. |
| 임시 기록 | `origin: "temporary"`, `isolated: true`, 실제 `endedAt`. 임시 프로젝트 외부 연결이 없음을 검토한다. |

GitHub 후보 목록에서는 PR의 merged 상태와 현재 head SHA 일치를 사용한다. Squash와 rebase의 병합 커밋 SHA가 달라도 PR 결과를 확인할 수 있다. 해당 SHA가 달라지거나 다른 열린 PR이 있으면 보류한다. GitHub 작업 브랜치나 Vercel 배포를 삭제하는 코드는 없다.

## TTL

승인받은 **전용 격리 프로젝트**의 보호된 테스트 템플릿에만 적용한다. `--scratch <project-id> --purpose <purpose>`는 만료 시각을 보여준다. 생성 승인을 받은 실행에서만 `NEON_LIFECYCLE_ALLOW_SCRATCH=1`, 프로젝트 범위의 `NEON_LIFECYCLE_CREATE_TOKEN`, `--create-scratch`를 사용한다. 데이터 복제 없이 템플릿 스키마로 생성하고 연결 문자열은 출력하지 않는다.

| 용도 | 옵션 | TTL |
| --- | --- | --- |
| 일회성 자동화 | `automation` | 4시간 |
| 일회성 개발·검증 | `check` | 24시간 |
| 기간이 확정된 기능 실험 | `feature` | 3일 |
| 기간이 확정된 통합 실험 | `integration` | 7일 |

브랜치를 열린 PR, Vercel, 장기 검증, 운영 환경에 연결할 때 이 임시 DB를 사용하지 않는다. Neon 자체 만료는 Actions kill switch나 48시간 유예의 적용 대상이 아니다. 실험이 길어지면 만료 전에 데이터와 환경을 점검하고 Neon Console에서 만료 시각을 수정한다. [Neon 브랜치 만료](https://neon.com/docs/guides/branch-expiration)

## 비용

목표는 평상시 3~5개, 점검 기준 8개, 추가 브랜치 비용 $0, 월 비용 $2~5다. 브랜치 수가 넘어도 자동으로 개발이나 사용 중인 환경을 차단하지 않는다. 가격을 확인해 정책에 입력하면 포함 브랜치를 넘는 현재 수와 유효 후보를 바탕으로 브랜치 요금과 월·연간 절감 추정치를 표시한다.

`--usage`는 지난 UTC 일까지의 사용량을 별도로 조회한다. 일 단위 분모와 확인한 포함 한도로 추정한 브랜치 초과비용에는 일중 변동과 다른 비용이 포함되지 않는다. 실제 총 누적 비용·월말 예상액은 Neon의 청구 화면에서 확인한다. Vercel 관리형은 Vercel Storage Usage·청구서를 확인한다. 공용 $5 예산 경고에는 사용 가능한 공급자 청구 알림을 사용한다. [요금제](https://neon.com/docs/introduction/plans) · [소비량 API](https://neon.com/docs/guides/consumption-metrics)

## 점검과 중단

- `NEON_LIFECYCLE_APPLY_ENABLED`의 기본은 비활성이다. 운영 승인 후 `1`을 설정하고 `neon-lifecycle-apply` 환경에는 별도의 `NEON_LIFECYCLE_DELETE_TOKEN`을 둔다. 환경의 배포 브랜치를 `master`로 제한한다. `NEON_LIFECYCLE_SCHEDULE_APPLY=1`은 별도 승인 후에만 둔다. PR 이벤트는 읽기 잡에만 전달되고 PR 코드나 의존성 설치를 실행하지 않는다.
- 중단하려면 APPLY 변수를 해제하고 대기·실행 중인 Actions 작업을 취소한다. 이미 공급자에 접수된 삭제는 작업 취소로 되돌릴 수 없다. 필요 시 관리 API 권한을 폐기하고, 같은 변경 창에서 Preview 재배포·환경 연결 변경을 피한다. 공급자 간 읽기와 삭제는 단일 트랜잭션으로 묶을 수 없다.
- 오류 뒤에는 AUDIT과 DRY_RUN을 다시 실행한다. 사라진 ID는 건너뛴다. 삭제 후 문제가 있으면 보존된 원본이나 검증한 백업으로 새 격리 브랜치를 만들고 Preview를 다시 연결한다. 기존 Vercel 배포의 불변 환경과 Neon 브랜치 삭제를 서로 복구할 수 있다고 가정하지 않는다.
