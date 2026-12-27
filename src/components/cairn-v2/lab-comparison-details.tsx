import { useMemo, useState } from "react";
import { ResearchHighlight } from "./research-summary";
import card from "./research-summary.module.css";
import { Button, InfoDisclosure, FactList } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import type { LabModel } from "@/lib/cairn-v2/lab-contract";
import styles from "./lab-comparison-details.module.css";

type Comparison = LabModel["comparison"];

import {useV42} from "./v42/mobile";
function Schedule({inline, summary, onExpand, children}:{inline:boolean; summary:React.ReactNode; onExpand:(open:boolean)=>void; children:React.ReactNode}) {
  return inline ? <>{summary}{children}</> : <InfoDisclosure onToggle={event => onExpand(event.currentTarget.open)} summary={summary}>{children}</InfoDisclosure>;
}

export function LabComparisonDetails({ current, comparison, periodLabel, estimated }: {
  current: Comparison["rows"][number];
  comparison: Comparison;
  periodLabel?: string;
  estimated?: boolean;
}) {
  const tension=useV42();
  const { locale, t } = useI18n();
  const { schedule, rows, coverage } = comparison;
  const [expanded, setExpanded] = useState(false);
  const [all, setAll] = useState(false);
  const buys = useMemo(() => schedule?.filter(flow => flow.direction === "inflow").length, [schedule]);
  const byDate = useMemo(() => schedule?.toSorted((a, b) =>
    a.executionServiceDate < b.executionServiceDate ? -1 : a.executionServiceDate > b.executionServiceDate ? 1 : 0
  ) ?? [], [schedule]);
  const index = byDate.findIndex(flow => flow.executionServiceDate >= current.serviceDate);
  const first = index < 0 ? Math.max(0, byDate.length - 3) : index;
  const selectedCount = byDate.filter(flow => flow.executionServiceDate === current.serviceDate).length;
  const upcoming = byDate.find(flow => flow.executionServiceDate > current.serviceDate);
  const previewStart = Math.min(first, Math.max(0, byDate.length - 3));
  const preview = byDate.slice(previewStart, previewStart + 3);
  const difference = -current.differenceKrw;
  const money = (krw: number, signed = false, exact = false) => {
    const format = { signDisplay: signed ? "exceptZero" : "auto", maximumFractionDigits: exact ? 20 : 0 } as const;
    return krw.toLocaleString(locale, format) + t("원", " KRW");
  };
  const portfolio = t("포트 경로", "Portfolio");
  const scenario = t("KODEX 200 가상 경로", "KODEX 200 scenario");
  const label = t("포트 − KODEX 200", "Portfolio − KODEX 200");
  const scheduleTitle = t("KODEX 200 가상 매매 일정", "KODEX 200 simulated trade schedule");
  const buy = t("매수", "Buy");
  const sell = t("매도", "Sell");
  const paths = [
    { name: portfolio, value: current.actualMarketValueKrw },
    { name: scenario, value: current.scenarioMarketValueKrw },
  ];
  const scale = Math.max(...paths.map(row => row.value));
  return <div className={styles.details+(tension?" pastDetailRows":"")}>
    {!tension && <ResearchHighlight label={<>{t("선택일 평가","Selected date")} · <time dateTime={current.serviceDate}>{current.serviceDate.replaceAll("-", ".")}</time>{estimated && t(" · 추정"," · Estimated")}</>}
      value={money(difference, true)}
      tone={difference > 0 ? "positive" : difference < 0 ? "negative" : undefined}
      note={label}/>}
    <section className={card.panel} aria-label={t("선택일 평가","Selected date")}>
      {!tension && <dl className={styles.paths}>
        {paths.map(({name,value}) => <div key={name}>
          <dt>{name}</dt><dd>{money(value)}</dd>
          {scale > 0 && value >= 0 && <dd aria-hidden="true" className={styles.track}>
            <i style={{width: value / scale * 100 + "%"}}/>
          </dd>}
        </div>)}
      </dl>}
      {current.valuationCarryDays > 0 && <p>{t("가격 관측일","Price date")} {current.valuationPriceDate} · {current.valuationCarryDays}{t("일 유지"," days carried")}</p>}
      <InfoDisclosure summary={t(tension ? "선택일 평가 기준" : "가격 관측일 · 반올림 전 금액", "Price date and unrounded values")}>
        <FactList rows={[
          {label:t("가격 관측일","Price date"),value:current.valuationPriceDate},
          ...(current.valuationCarryDays ? [{label:t("가격 유지 일수","Days carried"),value:current.valuationCarryDays}] : []),
          {label:portfolio,value:money(current.actualMarketValueKrw, false, true)},
          {label:scenario,value:money(current.scenarioMarketValueKrw, false, true)},
          {label,value:money(difference, true, true)}
        ]}/>
      </InfoDisclosure>
    </section>
    {current.hasPendingExecution && <p>{t("선택일에 반영을 기다리는 매매가 있어요.", "Some trades were still pending on this date.")}</p>}
    <section className={`${styles.schedule} ${card.panel}`} aria-label={scheduleTitle}>
      {(selectedCount > 0 || upcoming) && <FactList rows={[
        ...(selectedCount ? [{label:t("선택일 반영","Applied on selected day"),value:t(`${selectedCount}건`,`${selectedCount} trades`)}] : []),
        ...(upcoming ? [{label:t("다음 가상 반영일","Next scenario date"),value:upcoming.executionServiceDate}] : []),
      ]}/>}
      {schedule && buys !== undefined ? schedule.length ?
        <Schedule inline={tension} onExpand={setExpanded} summary={<span className={styles.scheduleSummary+(tension?" pastScheduleTitle":"")}>
          <span className="sr-only">{t(`총 ${schedule.length}건 · 매수 ${buys}건 · 매도 ${schedule.length - buys}건`,`${schedule.length} trades · ${buys} buys · ${schedule.length - buys} sells`)}</span>
          <b>{scheduleTitle}</b>
          <span aria-hidden="true">{t(`매수 ${buys}건`, `${buys} buys`)}</span>
          <span aria-hidden="true">{t(`매도 ${schedule.length - buys}건`, `${schedule.length - buys} sells`)}</span>
          {coverage.delayedExecutionRows>0 && <span>{t(`지연 실행 ${coverage.delayedExecutionRows}건`,`${coverage.delayedExecutionRows} delayed`)}</span>}
        </span>}>
          {(tension || expanded) && <>
            <small>{periodLabel} · {rows.length}{t("개 관측 기록", " observations")}</small>
            <ol aria-label={t("가상 매매 일정", "Simulated trade schedule")}>
              {(all ? byDate : preview).map((flow, i) =>
                <li key={flow.eventDate+i} data-side={tension ? flow.direction : undefined} data-current={tension ? flow.executionServiceDate===current.serviceDate : undefined}>
                  <div>
                    <time dateTime={flow.eventDate}>{flow.eventDate}</time>
                    <b>{flow.direction === "inflow" ? buy : sell}</b>
                    <strong>{money(flow.amountKrw)}</strong>
                  </div>
                  <dl className={styles.values}>
                    <div><dt>{t("가격 관측일", "Price date")}</dt><dd>{flow.executionPriceDate}</dd></div>
                    <div><dt>{t("가상 반영일", "Scenario date")}</dt><dd>{flow.executionServiceDate}</dd></div>
                  </dl>
                </li>)}
            </ol>
            {schedule.length > preview.length && <Button variant="bare" type="button" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? t("접기", "Show less") : t(`전체 ${schedule.length}건 보기`, `Show all ${schedule.length} trades`)}
            </Button>}
            <p>{t("시작 평가액에 포함된 거래는 한 번만 반영해요. 매매일과 가상 반영일은 다를 수 있어요.",
              "Trades in the opening valuation are counted once. Trade and scenario dates may differ.")}</p>
          </>}
        </Schedule>
        : <p>{t("반영된 가상 매매가 없습니다.", "No simulated trades were applied.")}</p>
        : <p>{t("개별 가상 매매 일정은 확인할 수 없습니다.", "The itemized simulated schedule is unavailable.")}</p>}
      {coverage.pendingAtEndRows > 0 && <p>{t("기간 말 반영 대기", "Pending at period end")} {coverage.pendingAtEndRows}</p>}
    </section>
  </div>;
}
