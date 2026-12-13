# Cairn Codex 설치와 확인

2026-12-13 KST에 원서비스 `vvchldmsdn/varda-labs`의 기본 폴더에서 확인했다. 로컬과 GitHub의 `master`는 모두 `7525bfab`였다. 아래 결과는 이 설치 시점에만 해당한다.

## 적용 범위

Windows Codex Desktop 26.1209.2770.0의 Cairn Labs 프로젝트에는 `~/Desktop/varda-labs` 하나만 연결돼 있었다. CLI는 0.177.1이며 CODEX_HOME과 WSL_DISTRO_NAME은 미설정이었다. 기본 폴더는 이미 trusted였다. 전역 및 프로젝트 루트에 우선 적용되는 override나 프로젝트 하위 지침은 발견되지 않았다. 의존성, 산출물, 다른 checkout은 대상에서 제외했다.

| 위치 | 설치 결과 |
| --- | --- |
| `~/.codex/AGENTS.md` | 한국어 협업·변경 보호·근거와 검증 구분 등 공통 원칙이 설계안과 일치해 보존했다. 사용자 역할 경로 `~/.codex/agents`와 사용자 스킬 경로 `~/.agents/skills`에 중복은 없었다. |
| [루트 지침](../../AGENTS.md) | Next 블록을 보존하고 사용자 영역을 교체했다. 주 Codex가 구현·검토 조율·수정·재검증을 맡는다. 작업 종료 시 기본 폴더와 원격 기준을 비교한다. |
| [프로젝트 설정](../../.codex/config.toml) | 기존 agents 표가 설계와 일치했다. 사용자 전역 설정과 프로젝트의 기존 sandbox·네트워크 값을 그대로 유지했다. 개인 환경 설정을 다른 환경에 배포하기 전에는 적용 범위를 따로 점검한다. |
| `.codex/agents/` | [UI](../../.codex/agents/cairn_ui_reviewer.toml), [데이터](../../.codex/agents/cairn_data_reviewer.toml), [보안](../../.codex/agents/cairn_security_reviewer.toml), [비용·운영](../../.codex/agents/cairn_cost_reviewer.toml) 파일이 각각 설계와 일치했다. 검토 전용 지침 자체는 보안 격리를 제공하지 않는다. |
| `.agents/skills/` | 이전 Varda 스킬 두 파일을 제거하고 [변경 완수](../../.agents/skills/cairn-delivery/SKILL.md), [화면 검증](../../.agents/skills/cairn-ui-qa/SKILL.md), [금융 데이터 검증](../../.agents/skills/cairn-data-check/SKILL.md)만 유지했다. |
| [기존 개발 기준](../development-workflow.md) | 제품 결정은 유지하고 운영 절차를 [계약 안내](contracts.md)와 [검증 명령](commands.md)에 연결했다. 이전 브랜치의 경로·명령 설명을 현재 파일에 맞게 갱신했다. |

이전 설치의 별도 작업 폴더는 수정하지 않았다. 현재 기본 폴더의 Git 제외 목록에서 프로젝트 지침·설정 자료 11개만 제외 해제했다. 다른 작업 폴더와 첨부 폴더의 제외는 유지했다. 설치 범위는 로컬이며 다른 checkout과 원격은 별도다.

## 확인 근거

- 설치 전후 변경 대상 밖의 추적 파일 2,934개와 전역 config의 SHA-256을 비교했다. 인증·MCP·플러그인·관리 정책과 기존 승인에는 손대지 않았다. 외부 연결 호출은 하지 않았다.
- 루트 Next 관리 블록은 원래 바이트 그대로다. 이 폴더의 Next 16.2.10에는 해당 dev 생성기가 없다. [잠금 파일](../../package-lock.json)의 16.3.4와 일치하는 다른 설치본에서 `app-info-log.js`의 에이전트 감지와 블록 검사 분기를 확인했다. 임시 폴더에서 `generate-agent-files.js`를 호출해 기존 사용자 문구 유지, 동일 블록 추가, 최신 블록 인식을 확인했다. 의존성 교체나 dev 서버 실행은 하지 않았다.
- TOML의 구문·필수 필드·역할 이름, YAML frontmatter, 스킬 이름과 경로, 상대 링크, npm 명령과 CI job을 검사했다. [공식 역할 문서](https://learn.chatgpt.com/docs/agent-configuration/subagents)와 설치된 CLI를 대조했다.
- 새 CLI 프로세스의 `codex debug prompt-input`에서 전역·루트 지침의 전체 내용과 도구 정의에 포함된 네 역할 설명을 확인했다. 로컬 app-server의 `skills/list`는 이 폴더에서 세 스킬을 repo 범위로 활성화했고 오류는 0건이었다. `config/read`에서 활성 프로젝트 계층과 `agents.enabled = true`, `max_concurrent_threads_per_session = 2`를 확인했다. 진단 원문에는 환경 정보가 포함될 수 있어 공유하지 않는다.
- 현재 Desktop 대화에서 이미 등록된 UI·데이터 검토역을 각각 한 번 호출했다. 두 응답은 읽기 전용 코드 검토 결과다. 새 CLI의 설정 발견과 이 대화에서의 역할 실행을 구분한다. 보안·비용 역할 실행, 세 번째 동시 호출 차단, 기존 대화의 설정 재로딩은 미검증이다.

### 소수점 매수 입력 검토

UI 검토에서 [입력 필드](../../src/components/native-trade-fields.tsx), [확인 화면](../../src/components/cairn-v2/reused/native-ledger-view.tsx), [거래 목록](../../src/components/native-ledger-records.tsx)을 확인했다. 주문 10,000원과 체결 0.1주 × 60 USD = 6 USD를 구분하며, 목록은 현금 정산 미확인을 표시한다. 신규 입력 확인 화면에도 미확인 여부를 명시하는 것은 개선 제안으로 남긴다.

데이터 검토에서 [입력 변환](../../src/components/native-trade-input.ts)과 [원장](../../src/lib/native-portfolio-ledger.ts)을 대조했다. 이 예시에서 결제 정보가 없으면 원장상 실제 출금과 원가를 확정하지 않는다. 투자 조회 전용 계산은 6 USD를 근거로 쓸 수 있으며 이를 결제 근거로 사용하지 않는다. 해당 예시에서 계약 위반을 확인하지 못했다.

실제 화면·저장·DB 동작, 앱 테스트, CI 실행과 필수 체크 강제, 정기 작업 상태, 비용과 배포는 확인하지 않았다. 다음 실제 변경에서는 수락 기준을 정하고 구현 후 필요한 독립 검토를 거쳐 관련 결함을 수정한다. 같은 재현과 영향받은 경로를 다시 검증해 결과를 통합한다.

## 다음 세션

Cairn Labs 기본 폴더에서 새 대화를 시작한다. CLI는 해당 폴더에서 `codex`를 실행한다. 새 구성이 보이지 않으면 클라이언트를 다시 시작하고 작업 경로와 신뢰 상태, override를 확인한다.

> 파일 수정 없이 활성 전역·프로젝트 지침과 Cairn 역할 4개, 스킬 3개, 동시 실행 상한을 확인해줘. 설정값과 실제 실행 근거를 구분해줘.

## 복원

사용자 홈의 `Cairn-Codex-Backups/20261213-master-01a26b17`에 원본과 복원 안내가 있다. 이전 설치 백업은 별개다.

1. `manifest.json`에서 복원할 항목의 original, backup, before를 확인한다. backup은 이 백업 폴더 기준 상대 경로다.
2. `installed.json`의 설치 직후 SHA-256 또는 삭제 상태와 현재 파일을 비교한다. 이후 편집된 파일은 따로 보존한다.
3. 원본 백업 해시가 before와 같은 항목만 원래 경로에 복사한다. 구 스킬의 폴더가 없으면 원래 경로를 다시 만든다. 전역·로컬 제외 목록은 필요한 경우에만 개별 복원한다.
4. 복원한 파일의 SHA-256과 Git 변경 목록을 대조하고 같은 기본 폴더에서 새 대화를 연다.
