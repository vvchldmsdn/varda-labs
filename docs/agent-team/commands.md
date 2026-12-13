# 변경별 검증 명령

[스크립트](../../package.json), [테스트 진입점](../../tests/run.mjs)과 각 helper의 import·환경 로딩을 현재 checkout에서 다시 확인한다. 다음 표는 실행 선택 기준이다. 실행 결과는 대상 HEAD와 미커밋 diff, 환경, 명령, 종료 코드, 실제 실행·실패·skip을 함께 기록한다. 공용 검사는 한 번만 실행하고 수정 후 관련 경로와 필수 검사를 재확인한다.

- 문서·설정은 아래 첫 행으로 시작한다. UI는 관련 테스트·lint와 영향받은 데스크톱 및 모바일 조작을 확인한다.
- 금액·정정은 독립 계산과 runner를 확인한다. [거래 회귀](../../tests/trade-reliability.test.mjs)는 [포트 주입](../../tests/helpers/import-with-ports.mjs)으로 외부 I/O를 대체한다. 실제 RLS·동시성·마이그레이션 변경은 격리 Postgres 검사를 추가한다.
- route·공통 타입·렌더링 변경은 타입과 빌드까지, 저장·복구 UI는 실제 앱 여정까지 넓힌다. 같은 코드 상태의 CI 결과를 재사용한다. 일반 검증에 운영 작업을 넣지 않는다.

| 명령 또는 job | 목적 | 환경 | 부작용 | 성공 근거 | 제약 |
| --- | --- | --- | --- | --- | --- |
| `git diff --check`, `git diff --cached --check` | 지침·문서 | 로컬 | 읽기 | 출력 없음·종료 0, 원본 비교 | 새 파일은 별도 TOML·YAML·링크·중복·Next 블록 검사. 로드·호출은 [설치 검증](setup.md)에서 확인 |
| `npm run lint` | UI·코드 | 로컬 ESLint | 설정과 파일 읽기 | 대상 진단과 종료 0 | 타입 검사는 별도 |
| `npm test` | 계산·권한·회귀 | Node, fixture·격리 테스트 | `node --no-warnings tests/run.mjs`, 임시 파일·메모리 DB 가능 | 명시적 import와 실제 사례명·기대값·요약 확인 | 새 import의 DB·provider 의존 재확인. skip 제외. `npm run test:coverage`도 같은 runner |
| `npm run build` | 컴파일·prerender | 로컬, 외부 읽기 가능 | `next build`, .next·폰트·환경 접근. prebuild는 OCR 파일 복사와 공유 도메인 검사 | 종료 0과 route 출력 | 실제 데이터 접근은 layout·prerender별 확인. 배포 증거 없음 |
| `npm run dev`, `npm start` | 수동 UI | 설정에 따라 외부 쓰기 가능 | 서버·인증·DB·시세 갱신, predev는 OCR 복사 | 목표 화면에서 실제 조작·응답 관찰 | localhost만으로 격리 불명 |
| `npm run build:vercel` | 승인된 배포 단계 | 외부 쓰기 가능 | [helper](../../scripts/vercel-build.mjs)의 일반 Preview는 preflight → db:migrate → postflight → build | 대상 검증과 단계별 성공 | 격리 Preview는 release 검증 후 빌드, Production에서 CAIRN_CONTRIBUTION_EFFECTS_MIGRATE=1이면 빌드 후 DB 적용 가능. 일반 검사에서 제외 |
| `npm run audit:data-integrity`, `npm run smoke:history-route` | 대상별 진단 | 외부 읽기·요청 가능 | DB·서버 요청·로그·호출량 가능 | 실제 대상과 보고 범위 확인 | script·환경·권한 확인 후에만 선택. dry-run도 비용 가능 |
| `npm run db:generate`, `npm run db:migrate`, `npm run db:studio` | 스키마 변경 | 로컬 생성 또는 외부 쓰기 | migration 파일 생성, 대상 DB 적용·편집 가능 | 스키마 diff·적용 대상·검증 결과 | 생성과 적용을 따로 승인 범위에 맞춰 수행 |
| `npm run rehearse:tenant-expand`, `npm run rehearse:identity-pairing-consume` | 변경 리허설 | 별도 폐기 DB | 실제 DDL·DML | 대상·변경·정리 증거 | rollback도 운영 격리 보장 없음 |
| `npm run smoke:auth-transport-route`, `npm run audit:accounts-tenant-rls`, `npm run audit:krx-gold-source` | 인증·RLS·시세 | 외부 요청 가능 | 각각 로그아웃 POST, DB 접근, provider 사용량 | 대상·예상 권한·응답 대조 | 세션·연결을 사전 확인하고 비밀값은 기록하지 않는다 |
| `npm run db:preview:preflight`, `npm run db:preview:postflight` | Preview 적용 전후 확인 | 외부 DB 읽기 | [검사 스크립트](../../scripts/preview-database-evidence.mjs)가 로컬 증거를 읽거나 쓴다 | 대상 DB와 전후 검사 결과 확인 | 일반 문서 검사에서 제외 |

스냅샷 생성, 식별자 배정, 권한 부여, 정리, 데이터 이관과 이력 수집은 일반 검증에서 제외한다. 이미 승인된 운영은 그 범위와 현재 상태를 확인한다.

## 브라우저와 자동 검증, 자원 관리

[Playwright 설정](../../playwright.config.ts)과 [reliability workflow](../../.github/workflows/reliability.yml), [실행 helper](../../scripts/reliability-ci.mjs), [격리 안내](../reliability-ci.md)를 기준으로 한다. PR과 master push에 정의된 다섯 job은 Node 24에서 `node scripts/reliability-ci.mjs --job <job>`으로 실행한다. 마지막 두 job에는 `--pg-bin <PostgreSQL 16 이상 bin 절대경로>`가 필요하다. 각 job은 소스 복사본과 제한된 환경에서 격리 검사를 수행한다. `output/reliability-ci/` 아래 해당 실행의 report.json·logs와 대상 SHA를 대조한다.

| 명령 또는 job | 목적 | 환경 | 부작용 | 성공 근거 | 제약 |
| --- | --- | --- | --- | --- | --- |
| `npm run test:e2e` 또는 `npm run test:e2e:ui` | 폼·모달·탐색 | Playwright, 외부 쓰기 가능 | dev 서버 또는 지정 URL, 쿠키·trace·영상 | desktop-chromium과 mobile-chromium에서 실제 동작과 상태 | PLAYWRIGHT_BASE_URL 지정 시 서버 생성 생략, 기본은 DATABASE_URL 상속 및 CI 밖 기존 서버 재사용 가능. [디자인 spec](../../e2e/presentation-and-auth.spec.ts)은 운영 금지. [인증 spec](../../e2e/authenticated-portfolio.spec.ts)은 E2E_AUTH_STORAGE_STATE 없으면 skip. 실제 기기 별도 |
| `lint-type` | 타입·route | 격리 | 생성 타입 | ESLint·next typegen·tsc --noEmit 모두 성공 | lint 단독과 구분 |
| `unit-tests` | runner 전체 | 격리 | 테스트 산출물 | full-tests와 사례별 결과 | 신규 import·skip 확인 |
| `production-build` | 빌드 | 격리, 폰트 네트워크 허용 | OCR·도메인 확인·빌드 파일 | next build --webpack 성공 | 배포·DB migration 제외 |
| `postgres-integration` | 원장·정정·RLS | 폐기용 loopback PG | 임시 클러스터·DDL·DML | postgres-report.json PASS | 기존 DB URL 금지, NOT RUN 제외 |
| `browser-journeys` | 저장 복구·모바일 | 격리 PG와 Chromium | 브라우저·테스트 DB·캡처 | browser 및 fullapp 두 보고서 PASS, 실제 Next 빌드 성공 | 브라우저 설치 필요. 한쪽 누락·skip 불가 |
| [Neon](../../.github/workflows/neon-branch-lifecycle.yml) `read` | PR 종료·재개방, 예약·수동 분류 | 외부 읽기 | DRY_RUN 또는 AUDIT, API 사용량·보고서 | 대상·권한·페이지 완전성과 분류 확인 | 토큰 만료·누락은 미검증 |
| Neon `apply` | 승인된 임시 자원 정리 | 외부 쓰기 | 브랜치 삭제 가능 | [보존 정책](../neon-branch-lifecycle.md), 최종 종료 후 최소 48시간·보호 상태와 재검증 결과 대조 | 해당 repo master에서 `NEON_LIFECYCLE_APPLY_ENABLED=1`과 수동 APPLY 또는 예약 시 `NEON_LIFECYCLE_SCHEDULE_APPLY=1`이 함께 필요하다. PR 이벤트만으로 실행하지 않는다 |

워크플로 정의로 필수 체크 강제, 예약 활성, 비용, 실제 성공을 추론하지 않는다. 별도 CI·예약·운영 변경을 시작하지 않는다.

### 기존 E2E 재사용

- [presentation-and-auth.spec.ts](../../e2e/presentation-and-auth.spec.ts)는 개발 전용 `?preview=design` 화면과 더미 인증 입력을 검증한다. Production URL에서 이 suite를 실행하지 않는다. mock 화면 통과는 실제 가입·원장·RLS의 증거가 아니다.
- [authenticated-portfolio.spec.ts](../../e2e/authenticated-portfolio.spec.ts)는 `E2E_AUTH_STORAGE_STATE`가 있으면 실제 Home → Today를 방문한다. 방문에 따른 자동 갱신/수집도 고려한다. 인증 state가 없어 skip된 검사는 통과한 사용자 여정으로 보고하지 않는다.
- `PLAYWRIGHT_BASE_URL`은 dev 서버 생성을 생략한다. 기본 설정도 프로세스의 `DATABASE_URL`을 상속하고 CI 외에는 기존 서버를 재사용한다. 가짜 DB URL fallback 하나가 격리를 증명하지 않는다. 연결된 `.env`의 값을 출력하지 말고 env 로더·변수 이름·대상 환경을 확인한다.
- 디자인 QA는 확인된 전용 localhost 서버와 DB/Auth/provider가 격리된 프로세스를 사용한다. 기존 설정/테스트를 재사용하고 전역 설정이나 새 프레임워크로 대체하지 않는다. 운영 연결이 금지된 작업에서는 실제 포트·서버·환경을 확인할 수 있을 때만 실행한다.
- 기존 desktop-chromium/Pixel 7 프로젝트와 실패 시 screenshot/video/trace를 재사용한다. 성공한 전후 화면은 수동으로도 캡처해야 한다. 공유용 근거는 비밀값 없는 `output/playwright/<작업명>/`에 두고, 인증 state·개인정보가 든 trace를 그대로 첨부하지 않는다.
