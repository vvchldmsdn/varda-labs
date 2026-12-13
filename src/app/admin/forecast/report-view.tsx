import type { ForecastReport } from "@/lib/forecast/report";

type Group = ForecastReport["groups" | "macroGroups"][number];
type Comparison = Group["comparisons"][number];
type Series = ForecastReport["series"][number];

const modelNames = {
  bootstrap: "기준 부트스트랩",
  economic: "경제 상태",
  mean_shrink: "평균 축소",
  eligible: "관측일 균등",
  policy_state: "경제 조건 가중",
  filtered: "변동성 조정",
  combined: "평균·변동성 조정",
};
const statuses: Record<string, string> = {
  running: "진행 중",
  completed: "완료",
  failed: "실패",
  partial: "일부 완료",
};
const reasons: Record<string, string> = {
  backfill_pending: "과거 자료 재시도 대기",
  source_unpublished: "공표되지 않은 관측월",
  missing_month: "월별 누락",
  daily_gap: "일별 공백",
  missing_ecos_key: "ECOS 인증키 미설정",
  invalid_ecos_key: "ECOS 인증키 형식 오류",
  ecos_provider_error: "ECOS 요청 오류",
  empty: "응답에 관측값 없음",
  stale: "최신 관측 지연",
  provider_unavailable: "공급처 응답 실패",
  provider_timeout: "응답 시간 초과",
  provider_aborted: "조회 중단",
  provider_schema: "응답 형식 불일치",
  provider_truncated: "응답 일부 누락",
  refresh_failed: "갱신 실패",
  duplicate_date: "관측일 중복",
  invalid_observation: "관측값 검증 실패",
  missing_rate_baseline: "직전 금리 없음",
  target_pair_missing: "금리 상·하한 짝 누락",
  target_range_inverted: "금리 상·하한 역전",
  calendar_unavailable: "회의 일정 미확인",
  unconfirmed_decision: "결정 결과 미확인",
  insufficient_macro_effective_count: "유효 표본 63개 미만",
  insufficient_macro_history: "관측 표본 189개 미만",
  invalid_macro_state: "경제지표 값 오류",
  deadline: "실행 시간 한도 도달",
  outcomes_deferred: "일부 채점 이월",
  issue_window_closed: "등록 시간 종료",
};

function reason(code: string) {
  const [key, date] = code.split(":");
  if (Object.hasOwn(reasons, key)) return [reasons[key], date].filter(Boolean).join(" ");
  if (/^provider_http_\d{3}$/.test(key)) return "공급처 오류 " + key.slice(-3);
  if (key.startsWith("economic_")) return "경제 모델 조건 미충족";
  if (key.startsWith("macro_missing_")) {
    const name = (
      {
        us_fed_target_midpoint: "미국 정책금리",
        kr_base_rate: "한국 기준금리",
        usdkrw: "원·달러 참고환율",
        us_cpi: "미국 물가",
        us_industrial_production: "미국 생산",
      } as Record<string, string>
    )[key.slice(14)];
    return (name ?? "경제지표") + " 자료 부족";
  }
  if (key.startsWith("macro_window_")) return key.slice(13) + " 경제지표 보류 · " + date + "구간";
  const gap = /^(live_input|outcome|retro_training|retro_outcome)_missing_(\d{4}-\d{2}-\d{2})$/.exec(key);
  if (gap)
    return (
      (gap[1].endsWith("outcome") ? "실현값 부족 " : "학습 자료 부족 ") +
      gap[2] +
      (date ? " · " + date + "구간" : "")
    );
  return "기타 검증 오류";
}

function fmt(value: number | null, digits = 2, suffix = "") {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toLocaleString("ko-KR", { maximumFractionDigits: digits }) + suffix;
}
const pct = (p: number | null) => fmt(p == null ? null : p * 100, 1, "%");
const interval = (bounds: number[] | null) =>
  bounds ? bounds.map((v) => fmt(v, 5)).join(" ~ ") : "표본 부족";
const muted = "text-sm leading-6 text-[var(--muted)]";
const heading = "text-xl font-semibold tracking-tight";
const disclosure = "cursor-pointer py-3 text-sm font-medium leading-6 hover:text-[var(--brand)]";

function ModelDetail({ item }: { item: Comparison }) {
  const { model, count, metrics, delta, bootstrap, blocks, lossBins, seedSensitivity } = item;
  const base = model === "bootstrap";
  return (
    <details className="border-t border-[var(--line)]">
      <summary className={disclosure}>
        {modelNames[model]} · {count}건
        <span className="ml-2 font-normal text-[var(--muted)]">
          {base ? "CRPS " : "CRPS 차이 "}
          {fmt(base ? metrics.logCRPS : delta.logCRPS, 5)}
        </span>
      </summary>
      <div className="space-y-3 pb-5 text-sm leading-6">
        <p>
          같은 기준일 {count}건 · 중복 없는 기간 {item.nonOverlappingCount}건 · 모델 누락{" "}
          {item.unavailableCount}건
        </p>
        <dl className="grid grid-cols-[1fr_auto] gap-x-2">
          <dt>분포 오차 CRPS</dt>
          <dd>{fmt(metrics.logCRPS, 5)}</dd>
          <dt>손실 확률 Brier 점수</dt>
          <dd>{fmt(metrics.lossBrier, 5)}</dd>
          <dt>중앙값 절대오차</dt>
          <dd>{fmt(metrics.medianErrorPctPoints, 2, "%p")}</dd>
          <dt>최대 낙폭 절대오차</dt>
          <dd>{fmt(metrics.mddErrorPctPoints, 2, "%p")}</dd>
          <dt>고점 미회복 기간 오차</dt>
          <dd>{fmt(metrics.durationErrorSteps, 1, "일")}</dd>
          <dt>두 자산 동반 하락 Brier</dt>
          <dd>{fmt(metrics.jointDownsideBrier, 5)}</dd>
        </dl>
        {!base && (
          <div className="space-y-1 rounded-lg bg-[var(--wash)] p-3">
            <p className="font-semibold">같은 표본의 기준 모델과 비교</p>
            <p>
              기준 CRPS {fmt(bootstrap.logCRPS, 5)} · Brier {fmt(bootstrap.lossBrier, 5)}
            </p>
            <p>
              차이 {fmt(delta.logCRPS, 5)} · {fmt(delta.lossBrier, 5)}
            </p>
            <p>겹치지 않는 구간의 CRPS 차이 {fmt(item.disjointDelta.logCRPS, 5)}</p>
            <p>차이의 95% 구간 · 블록 길이 {blocks.length}건</p>
            <p>CRPS {interval(blocks.logCRPSDelta95)}</p>
            <p>Brier {interval(blocks.lossBrierDelta95)}</p>
            {seedSensitivity && (
              <p>
                난수 시드 비교 {seedSensitivity.count}건 · CRPS 차이 기본{" "}
                {fmt(seedSensitivity.primaryDelta.logCRPS, 5)} / 대체{" "}
                {fmt(seedSensitivity.alternateDelta.logCRPS, 5)}
              </p>
            )}
          </div>
        )}
        <div>
          <p className="font-semibold">예측 구간에 실제 수익률이 포함된 비율</p>
          {metrics.intervals.map((band) => (
            <p key={band.level}>
              {band.level}% 구간 · 포함 {pct(band.coverage)} · 폭 {fmt(band.widthPctPoints, 1, "%p")}
            </p>
          ))}
        </div>
        <div>
          <p className="font-semibold">손실 예상 확률과 실제 빈도</p>
          {lossBins
            .filter((bin) => bin.count > 0)
            .map((bin) => (
              <p key={bin.from}>
                {pct(bin.from)}~{pct(bin.to)} · {bin.count}건 · 예상 {pct(bin.predicted)} / 실제{" "}
                {pct(bin.observed)}
              </p>
            ))}
        </div>
      </div>
    </details>
  );
}

function Period({ group, macro = false }: { group: Group; macro?: boolean }) {
  const { horizon, latest, pending, scored, prediction, comparisons, excluded } = group;
  return (
    <article className="min-w-0 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3">
      <h3 className="flex flex-wrap items-center justify-between gap-x-2">
        <strong className="text-xl">{horizon}개 시장 구간</strong>
        <span className={muted}>{latest ? "기준일 " + latest : "등록 전"}</span>
      </h3>
      <p className="my-2 text-sm">
        채점 완료 {scored}건{group.kind === "live" && " · 대기 " + pending + "건"}
      </p>
      {prediction && (
        <div className="my-3 border-l-2 border-[var(--brand)] pl-3 text-sm leading-6">
          <p className={muted}>
            {prediction.cutoff} {macro ? "경제 조건 가중 예측" : "기준 모델 예측"}
          </p>
          <p>
            중앙값 <strong>{fmt(prediction.median, 2, "%")}</strong> · 손실 확률{" "}
            <strong>{pct(prediction.loss)}</strong>
          </p>
          <p>
            80% 구간 {fmt(prediction.low, 2, "%")} ~ {fmt(prediction.high, 2, "%")}
          </p>
          {"factors" in prediction && (
            <details>
              <summary className={disclosure}>경제지표와 표본 확인</summary>
              <p>
                관측 {fmt(prediction.observed)}개 · 가중치 적용 후 유효 표본 {fmt(prediction.effective, 1)}개
              </p>
              {prediction.factors.map((factor, i) => (
                <p key={factor.label} className="my-2">
                  {factor.label}
                  {i >= 3 && " 전년 동월 대비"}
                  <br />
                  {factor.date} · <strong>{fmt(factor.value, 3, i === 2 ? "원" : "%")}</strong>
                </p>
              ))}
            </details>
          )}
        </div>
      )}
      {group.matched && (
        <div className="my-3 rounded-lg bg-[var(--wash)] p-3 text-sm leading-6">
          <p className="font-semibold">같은 관측일에서 가중 효과</p>
          <p>
            CRPS 차이 {fmt(group.matched.delta.logCRPS, 5)} · Brier 차이{" "}
            {fmt(group.matched.delta.lossBrier, 5)}
          </p>
          <details>
            <summary className={disclosure}>95% 구간과 난수 영향</summary>
            <p>겹치지 않는 표본 {group.matched.nonOverlapping}건</p>
            <p>CRPS {interval(group.matched.blocks.logCRPSDelta95)}</p>
            <p>Brier {interval(group.matched.blocks.lossBrierDelta95)}</p>
            {group.matched.seed && (
              <p>
                CRPS 차이 · 기본 {fmt(group.matched.seed.primaryDelta.logCRPS, 5)} / 대체{" "}
                {fmt(group.matched.seed.alternateDelta.logCRPS, 5)}
              </p>
            )}
          </details>
        </div>
      )}
      {excluded > 0 && (
        <p className="my-2 text-sm text-[var(--warning)]">비교 조건 불일치 {excluded}건 제외</p>
      )}
      {group.commonCount > 0 && (
        <details className="border-y border-[var(--line)]">
          <summary className={disclosure}>
            {macro ? "세" : "다섯"} 모델 공통 기준일 {group.commonCount}건
          </summary>
          <div className="mb-3 grid grid-cols-[1fr_auto_auto] gap-x-3 gap-y-1 text-sm">
            <span>모델</span>
            <span>CRPS</span>
            <span>Brier</span>
            {group.commonMetrics.map((row) => (
              <div key={row.model} className="contents">
                <span>{modelNames[row.model]}</span>
                <span>{fmt(row.crps, 5)}</span>
                <span>{fmt(row.brier, 5)}</span>
              </div>
            ))}
          </div>
        </details>
      )}
      {comparisons.length === 0 ? (
        <p className={muted}>{pending ? "실현 수익률 확인 후 채점합니다." : "비교할 결과가 없습니다."}</p>
      ) : (
        comparisons.map((item) => <ModelDetail key={item.model} item={item} />)
      )}
      {!macro && comparisons.length > 0 && !comparisons.some((c) => c.model === "economic") && (
        <p className={muted}>경제 상태 모델은 비교 가능한 표본이 없습니다.</p>
      )}
    </article>
  );
}

function seriesStatus(item: Series) {
  if (!item.checked) return "확인 전";
  if (item.issues.length) return reason(item.issues[0]);
  if (item.stale) return "관측 지연";
  if (item.repair) return "누락 재확인";
  return item.last ? "관측값 있음" : "미수집";
}

function attention(item: Series) {
  return Boolean(!item.last || item.stale || item.repair || item.issues.length);
}

function Coverage({ series }: Pick<ForecastReport, "series">) {
  const sorted = [...series].sort((a, b) => Number(attention(b)) - Number(attention(a)));
  return (
    <section id="forecast-series" className="scroll-mt-6 py-6">
      <h2 className={heading}>경제지표 수집</h2>
      <p className={muted}>
        관측일 기준입니다. 월별 값은 해당 월 1일로 표기합니다. 과거에 처음 발표한 시각이나 당시 수치가 확인된
        자료는 아닙니다.
      </p>
      <div className="mt-4 divide-y divide-[var(--line)] border-y border-[var(--line)]">
        {sorted.map((item) => (
          <details key={item.key}>
            <summary className={disclosure}>
              <span className="inline-grid w-[92%] gap-x-4 align-top md:grid-cols-[1fr_9rem_12rem]">
                <span>{item.name}</span>
                <span className="font-normal text-[var(--muted)]">
                  {item.last ? "최근 " + item.last : "관측값 없음"}
                </span>
                <span className={attention(item) ? "text-[var(--warning)]" : "text-[var(--muted)]"}>
                  {seriesStatus(item)}
                </span>
              </span>
            </summary>
            <div className="space-y-1 pb-4 pl-4 text-sm leading-6">
              <p>
                {item.source} · {{ daily: "일별", monthly: "월별", event: "결정일" }[item.frequency]} ·{" "}
                {fmt(item.count)}건
              </p>
              {item.last && (
                <p>
                  {item.first} ~ {item.last} · 최솟값 {fmt(item.min, 4)} / 최댓값 {fmt(item.max, 4)} (
                  {item.unit})
                </p>
              )}
              {item.scheduled && <p>다음 예정일 {item.scheduled}</p>}
              {item.checked && <p>마지막 확인 {item.checked} KST</p>}
              {item.repair && <p>재확인 대상 {item.repair}</p>}
              {item.issues.length > 0 && (
                <p className="text-[var(--warning)]">{item.issues.map(reason).join(" · ")}</p>
              )}
            </div>
          </details>
        ))}
      </div>
    </section>
  );
}

function RecentJobs({ jobs }: Pick<ForecastReport, "jobs">) {
  return (
    <section id="forecast-jobs" className="scroll-mt-6 py-6">
      <h2 className={heading}>최근 실행</h2>
      {!jobs.length && <p className={muted}>실행 기록이 없습니다.</p>}
      {jobs.map((job) => (
        <details key={job.day} className="border-b border-[var(--line)]">
          <summary className={disclosure}>
            {job.day} {job.started} · {statuses[job.status] ?? "상태 미확인"}
            <span className="ml-3 inline-block text-[var(--muted)]">
              90구간 등록 {fmt(job.issued)} · 채점 {fmt(job.scored)} · 보류 {fmt(job.blocked)}
            </span>
          </summary>
          <div className="space-y-1 pb-4 pl-4 text-sm leading-6">
            <p>
              지표 조회 {fmt(job.checked)} · 문제 {fmt(job.failed)} · 이월 {fmt(job.deferred)}
            </p>
            <p>
              외부 호출 {fmt(job.calls)} · 기록 추가 {fmt(job.added)} · 과거 보완 {fmt(job.backfills)}
            </p>
            <p>
              90구간 평가 시점 대기 {fmt(job.waiting)} · 과거 재현 저장 {fmt(job.retrospective)}건(시드별) · 경제
              모델 제외 {fmt(job.skippedEconomic)}
            </p>
            <p>
              252구간 등록 {fmt(job.macroIssued)} · 채점 {fmt(job.macroScored)} · 보류 {fmt(job.macroBlocked)}
              {" "}· 평가 시점 대기 {fmt(job.macroWaiting)} · 과거 재현{" "}
              {fmt(job.macroRetro)}건(시드별)
            </p>
            {job.macroIssues.length > 0 && (
              <p className="text-[var(--warning)]">
                252구간 · {[...new Set(job.macroIssues.map(reason))].join(" · ")}
              </p>
            )}
            {job.issues.length > 0 && (
              <p className="text-[var(--warning)]">90구간 · {[...new Set(job.issues.map(reason))].join(" · ")}</p>
            )}
          </div>
        </details>
      ))}
    </section>
  );
}

export function ForecastReportView({ report, enabled }: { report: ForecastReport; enabled: boolean }) {
  const { jobs, series, groups, macroGroups } = report;
  const live = groups.filter((group) => group.kind === "live");
  const last = jobs[0];
  return (
    <div lang="ko" className="min-w-0 break-keep tabular-nums [overflow-wrap:anywhere]">
      <header className="pb-5 pt-2">
        <p className="text-xs font-semibold tracking-wide text-[var(--brand)]">CAIRN LABS · 관리자</p>
        <h1 className="mt-1 text-3xl font-semibold">예측 검증</h1>
        <p className="mt-2 text-sm leading-6">
          KODEX 200과 VOO에 각각 50%를 배분한 고정 비교 대상입니다. 원화 기준으로 매매 없이 보유한 수익률을
          평가합니다.
        </p>
        <nav className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="검증 요약">
          {[
            [
              "live",
              "90구간 사전 예측 채점 대기",
              live.reduce((n, item) => n + item.pending, 0) + "건",
            ],
            [
              "policy",
              "252구간 사전 예측 채점 대기",
              macroGroups.filter((g) => g.kind === "live").reduce((n, item) => n + item.pending, 0) + "건",
            ],
            ["series", "확인이 필요한 경제지표", series.filter(attention).length + " / " + series.length],
            [
              "jobs",
              "최근 실행",
              last ? last.day + " · " + (statuses[last.status] ?? "미확인") : "기록 없음",
            ],
          ].map(([id, label, value]) => (
            <a
              key={id}
              href={"#forecast-" + id}
              className="rounded-lg bg-[var(--wash)] px-4 py-3 hover:underline"
            >
              <span className={muted}>{label} ↓</span>
              <strong className="block text-lg">{value}</strong>
            </a>
          ))}
        </nav>
        <p className="mt-3 text-sm leading-6">
          {enabled ? "자동 실행 설정 켜짐 · 매일 15:30 KST 예정" : "자동 실행 설정 꺼짐"} · 읽기 전용 · 모형별{" "}
          {fmt(report.pathCount)}경로
        </p>
      </header>
      <section id="forecast-live" className="scroll-mt-6 py-6">
        <h2 className={heading}>사전 예측 · {report.trainingSteps}구간 학습</h2>
        <p className={muted}>
          주말에 다음 개장 전 예측을 저장하고, 각 평가 기간이 지난 뒤 관측값이 확보되면 채점합니다. 기간은
          서비스 기준일 수입니다.
        </p>
        <div className="mt-4 grid items-start gap-3 xl:grid-cols-3">
          {live.map((group) => (
            <Period key={group.horizon} group={group} />
          ))}
        </div>
      </section>
      <section className="py-6">
        <h2 className={heading}>과거 재현 · {report.trainingSteps}구간 학습</h2>
        <p className={muted}>
          {report.retroEnd}까지의 수정 이력을 포함한 자료로 최근 구간부터 계산합니다. 겹치지 않는 이전 구간도
          순환하며 검증합니다.
        </p>
        <div className="mt-4 grid items-start gap-3 xl:grid-cols-3">
          {groups
            .filter((g) => g.kind === "retro")
            .map((group) => (
              <Period key={group.horizon} group={group} />
            ))}
        </div>
        <details className="mt-3">
          <summary className={disclosure}>점수와 표본 해석</summary>
          <div className={muted}>
            <p>
              기간별 최근 채점 {report.sample}건 안에서 기준 모델과 후보가 모두 있는 날짜만 비교합니다. 과거
              재현은 두 난수 시드의 입력과 실현 결과도 일치해야 합니다.
            </p>
            <p>
              CRPS는 로그 수익률 분포의 오차, Brier는 확률 예측의 오차입니다. 두 점수 모두 작을수록 좋습니다.
              차이는 후보에서 기준을 뺀 값입니다. 동반 하락은 두 자산이 각각 5% 이상 하락한 경우입니다.
            </p>
            <p>
              기간 중복을 반영해 연속 표본을 묶어 재추출한 95% 구간을 표시합니다. 표본이 부족하면 구간을
              계산하지 않습니다. 검증 결과로 실제 모델을 자동 교체하지 않습니다.
            </p>
          </div>
        </details>
      </section>
      <section id="forecast-policy" className="scroll-mt-6 border-t border-[var(--line)] py-6">
        <h2 className={heading}>경제 상황을 반영한 252구간 모형</h2>
        <details className="my-3" id="portfolio-trials">
          <summary className={disclosure}>베타 선택 모형 · 사전 검증</summary>
          <p className={muted}>KODEX 200과 VOO에 절반씩 배분한 공용 검증입니다. 같은 기준일의 과거 수익률 경로와
            비교해 분포 오차(CRPS)와 손실 확률 오차(Brier)의 차이를 표시합니다. 음수면 해당 오차가 더 작습니다.
            최근 {report.sample}개 채점일 중 함께 발행한 경우만 셉니다.</p>
          <ul className="mt-2 grid gap-3 sm:grid-cols-2">
            {report.portfolioTrials.map(row=><li key={row.version+row.horizon} className={muted}>
              <strong>{row.mode==="adjusted"?"변동성 조정":"정책금리 연동"} · {row.horizon}단계</strong>
              <div>{row.pending ? row.pending+" 기준 채점 대기":"현재 대기 중인 발행 없음"}</div>
              <div>채점 {row.count}건 · ΔCRPS {fmt(row.crps,5)} · ΔBrier {fmt(row.brier,5)}</div>
            </li>)}
          </ul>
        </details>
        <p className="my-2 text-sm leading-6">
          한·미 정책금리와 원·달러 환율, 미국 물가와 산업생산이 기준일과 비슷한 날에 더 큰 가중치를 줍니다.
          경로를 만드는 동안 기준 경제 상황은 고정합니다.
        </p>
        <details>
          <summary className={disclosure}>세 모형의 차이와 자료 시점</summary>
          <div className={muted}>
            <p>
              기준 모형은 전체 252개 구간에서 시작일을 고릅니다. 관측일 균등 모형은 다섯 지표가 있는 날에서
              같은 확률로 고릅니다. 경제 조건 가중 모형은 같은 날들에서 균등 확률과 유사도에 따른 확률을
              절반씩 섞습니다.
            </p>
            <p>
              가중 효과는 경제 조건 가중 점수에서 관측일 균등 점수를 뺀 값입니다. 음수면 오차가 줄었습니다. 각
              모형의 상세 비교 기준은 전체 252구간입니다.
            </p>
            <p>
              발표 지연을 반영하고 과거 수정값을 포함합니다. 과거에 최초 발표된 값과 다를 수 있습니다. 사전
              예측은 발행할 때 사용한 자료로 고정합니다.
            </p>
          </div>
        </details>
        {(["live", "retro"] as const).map((kind) => (
          <div key={kind} className="mt-4">
            <h3 className="font-semibold">{kind === "live" ? "사전 예측" : "과거 재현"}</h3>
            <div className="mt-2 grid items-start gap-3 xl:grid-cols-3">
              {macroGroups
                .filter((g) => g.kind === kind)
                .map((group) => (
                  <Period key={group.horizon} group={group} macro />
                ))}
            </div>
          </div>
        ))}
        <p className={muted}>
          검증 버전 · {report.version} / {report.macroVersion}
        </p>
      </section>
      <RecentJobs jobs={jobs} />
      <Coverage series={series} />
    </div>
  );
}
