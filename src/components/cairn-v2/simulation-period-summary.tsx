"use client";

import { metricStatus } from "@/lib/cairn-v2/metric-status";
import { useState } from "react";
import { Button, InfoDisclosure } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import type { SimulationRead } from "@/lib/cairn-v2/simulation-contract";
import { formatNumber, formatPercent } from "./ui/format";
import styles from "./simulation-result.module.css";

export function SimulationPeriodSummary({ read, fixedOnly = false }: { read: SimulationRead; fixedOnly?: boolean }) {
  const { t } = useI18n();
  const { periods, personalHistory: records, model } = read;
  if (!periods) return null;
  const source = read.economic?.source ?? model?.execution.source;
  const pathCount = read.economic?.result.assumptions?.pathCount ?? model?.execution.assumptions?.pathCount;
  const requested = periods.marketEnd ?? t("최근 공통일", "Latest common date");
  const count = records?.points.length ?? 0;
  const first = records?.points[0]?.date, last = records?.points.at(-1)?.date;
  const missing = model?.candidate.instruments.filter(row =>
    row.classification === "listed_instrument" && (row.weightBps ?? 0) > 0 && row.admissionStatus !== "ready") ?? [];
  const marketCoverage = read.economic?.marketCoverage ?? model?.marketCoverage;
  const common = marketCoverage?.common;
  const carried = marketCoverage?.carriedFxDays;
  const marketError = !fixedOnly && !source && marketCoverage;
  return <section className={styles.periods} aria-label={t("조회 및 계산 기간", "Record and simulation periods")}>
    <dl>
      <div><dt>{t("실제 기록", "Personal records")}</dt>
        <dd>{records ? <>
          {t(`평가 ${count - records.excludedDays}일`, `${count - records.excludedDays} valuation days`)}
          {records.excludedDays > 0 && t(` · 합계 제외 ${records.excludedDays}일`, ` · ${records.excludedDays} excluded`)}
        </> : t("조회 불가", "Unavailable")}</dd>
        <dd>{periods.recordFrom ?? t("처음", "First")} — {periods.recordTo}</dd>
      </div>
      <div><dt>{t("과거 시장", "Market history")}</dt>
        <dd>{source && read.economic ? t(`공통 수익률 ${source.returnStepCount}개 확인`, `${source.returnStepCount} common returns verified`)
          : source ? t(`공통 수익률 ${source.returnStepCount}개`, `${source.returnStepCount} common returns`)
          : t(`수익률 ${periods.marketSteps}개 요청 · 미사용`, `${periods.marketSteps} returns requested · unused`)}</dd>
        <dd>{source ? `${source.firstServiceDate} — ${source.lastServiceDate}` : requested}</dd>
      </div>
      <div><dt>{t("미래 경로", "Simulated paths")}</dt>
        <dd>{source && pathCount ? t(`${periods.horizon}단계 · ${formatNumber(pathCount)}개 경로`, `${periods.horizon} steps · ${formatNumber(pathCount)} paths`)
          : t(`${periods.horizon}단계 요청 · 경로 미생성`, `${periods.horizon} steps requested · no paths generated`)}</dd>
      </div>
    </dl>
    {periods.marketSteps===90 && !!carried?.length && <InfoDisclosure className={styles.disclosure} summary={t(`이전 환율 적용 · ${carried.length}일`, `Earlier FX rates · ${carried.length} days`)}>
      <p>{t("당일 환율이 없어 최대 3일 전의 저장 환율을 적용했습니다.", "Same-day FX was missing. The stored rate was up to 3 days old.")} {carried.join(", ")}</p>
    </InfoDisclosure>}
    {marketError && <>
      {marketError.calendar==="insufficient" && <p>{t("기준일 이전의 시장 관측 수가 부족해요.","Not enough observations before this date.")}</p>}
      {marketError.calendar === "unavailable" && <p>{t("기준일이 거래 관측일이 아니거나 검증된 시장 달력(2024~2026년)의 범위를 벗어납니다.", "The date is outside the verified 2024–2026 calendar or is not an observed trading day.")}</p>}
      <p>{common ? t(`조회 범위에서 가장 긴 공통 구간은 ${common.from} — ${common.to}입니다. 수익률 ${common.steps}개가 연속으로 확인됐습니다.`,
        `Longest verified common interval in this scan: ${common.from} — ${common.to} · ${common.steps} returns.`)
        : t("조회 범위에서 연속된 공통 수익률을 확인하지 못했습니다.", "No continuous common returns were verified within this scan.")}</p>
      {marketError.blockers.length > 0 && <p>{t("중복 또는 유효하지 않은 시장 자료", "Duplicate or invalid market data")} · {marketError.blockers.join(", ")}</p>}
      {missing.length > 0 && <InfoDisclosure className={styles.disclosure} open summary={t(`자료가 부족한 종목 ${missing.length}개`, `${missing.length} holdings with missing data`)}>
        <ul>{missing.map(row => {
          const coverage = row.storedCoverage;
          const reasons = Array.isArray(coverage.reasons) ? coverage.reasons : [];
          const fx = reasons.some(reason => reason === "missing_fx" || reason === "stale_fx");
          const price = reasons.some(reason => reason.includes("price")) || !row.provenance.qualifiedRowCount;
          const conflict = row.admissionStatus === "blocked_invalid_input" && row.provenance.storedRowCount;
          return <li key={row.instrumentKey}><strong>{row.ticker} · {row.market}</strong>{" "}
            {[
              price && t("확정 조정 종가 부족", "Missing finalized adjusted close"),
              fx && t("해당 날짜의 원·달러 환율 부족", "Missing date-specific USD/KRW"),
              conflict && t("제공사 출처 확인 필요", "Unverified provider"),
              !price && !fx && !conflict && t("공통 관측일 부족", "Insufficient common dates"),
            ].filter(Boolean).join(" · ")}
            {marketError.calendar === "supported" && typeof coverage.readyReturnCount === "number" &&
              ` (${coverage.readyReturnCount}/${periods.marketSteps})`}
            {row.provenance.sourceDateFrom && <small>{row.provenance.sourceDateFrom} — {row.provenance.sourceDateTo}</small>}
          </li>;
        })}</ul>
      </InfoDisclosure>}
    </>}
    {records && <InfoDisclosure className={styles.disclosure} summary={t("개인 평가와 저장 수익률", "Personal valuations and saved returns")}>
      <p>{count ? `${first} — ${last}` : t("승인된 관측이 없습니다.", "No verified records.")}
        {" · "}{t("입력 버전", "Input revision")} {records.revision.slice(0,10)}</p>
      <p>{t("평가액은 현금을 제외합니다. 저장 수익률은 각 기록의 기준을 따릅니다. 개인 평가액 증감은 시장 표본에서 제외하며, 확인되지 않은 값은 —로 표시합니다.",
        "Valuations exclude cash. Saved returns retain their original basis. Personal valuation changes are excluded from market sampling. A dash marks an unverified value.")}</p>
      {records.reasons.length > 0 && <p>{records.reasons.join(" · ")}</p>}
      {count > 0 && <PersonalRecords key={read.readReceipt} points={records.points} />}
    </InfoDisclosure>}
  </section>;
}

function PersonalRecords({points}: {points:NonNullable<SimulationRead["personalHistory"]>["points"]}) {
  const { t } = useI18n();
  const [limit,setLimit] = useState(20);
  return <div className={styles.tableScroll} role="region" aria-label={t("개인 기록", "Personal history")} tabIndex={0}>
    <table><thead><tr><th>{t("기준일", "Date")}</th><th>{t("평가액", "Value")} (KRW)</th><th>{t("저장 수익률", "Saved return")}</th></tr></thead>
      <tbody>{points.slice(-limit).reverse().map(row =>
        <tr key={row.date}><th scope="row">{row.date}
          {row.estimated && row.valueKrw!=null && <small>{t("추정", "Estimated")}</small>}
          {row.exclusions.length > 0 && <small>{t("제외", "Excluded")} · {row.exclusions.join(", ")}</small>}
        </th>
          <td title={t(...metricStatus(row.valueKrw,{estimated:row.estimated,partial:row.exclusions.length>0}).label)}>{row.valueKrw == null ? t("확인 필요","Needs verification") : formatNumber(row.valueKrw,{maximumFractionDigits:0})}</td>
          <td title={t(...metricStatus(row.returnPct,{estimated:row.estimated}).label)}>{row.returnPct == null ? t("확인 필요","Needs verification") : formatPercent(row.returnPct,2,true)}</td>
        </tr>)}</tbody>
    </table>
    {limit < points.length && <Button type="button" variant="bare" onClick={()=>setLimit(n=>n+50)}>
      {t("이전 기록 더 보기","Show earlier records")} ({limit}/{points.length})
    </Button>}
  </div>;
}
