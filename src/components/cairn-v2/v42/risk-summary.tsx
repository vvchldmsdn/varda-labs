import { useState, type ReactNode } from "react";
import { Button } from "@/components/cairn-ui";
import type { RiskMetric } from "../research-position";
import { instrumentLabel } from "@/lib/instrument-display";
import { useI18n } from "@/components/i18n/locale-provider";
import type { PortfolioRiskReadModel } from "@/lib/portfolio-risk-read-model";
import type { PortfolioRiskInstrumentMetrics } from "@/lib/portfolio-risk-types";
import type { RiskProps, RiskPicker } from "./tension-matrix";
import { HoldingReadStatus } from "../v16-holding-read";
import styles from "./risk.module.css";

const valid = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);
const num = (v: number | null, places = 2) => valid(v) ? (Math.abs(v) < .5 * 10 ** -places ? 0 : v).toFixed(places).replace("-", "−") : "—";
const pct = (v: number | null, places = 1) => valid(v) ? num(v, places) + "%" : "—";
const pointSign = (v: number) => Math.abs(v) < .05 ? 0 : Math.sign(v);
const difference = (v: number | null) => valid(v) ? Math.abs(v) : -1;

function Reading({ title, value, caption }: { title: string; value: string; caption: string }) {
  return <div><dt>{title}</dt><dd>{value}</dd><dd>{caption}</dd></div>;
}

function Bar({ label, value, limit, display, tone, centered = false }: {
  label: string; value: number | null; limit: number; display: string;
  tone: "muted" | "ink" | "blue" | "soft"; centered?: boolean;
}) {
  const length = valid(value) && limit > 0 ? Math.min(1, Math.abs(value) / limit) : 0;
  return <div className={styles.bar} data-tone={tone}>
    <span>{label}</span>
    <div className={styles.track} data-centered={centered} aria-hidden="true">
      {valid(value) && <i data-negative={value < 0} style={{ width: length * (centered ? 50 : 100) + "%" }}/>}
    </div>
    <b>{display}</b>
  </div>;
}

export function RiskSummary({ model, partial, down }: { model: PortfolioRiskReadModel; partial: boolean; down: boolean }) {
  const { t, locale } = useI18n();
  const { instruments, portfolio: p } = model.calculation;
  if (!p || !instruments.length) return null;
  const enb = p.riskContributionEnb.value;
  const base = p.weightedAverageStandaloneVolatilityAnnualized, vol = p.volatilityAnnualized;
  const limit = Math.max(base, vol), effect = p.diversificationBenefitPct.value;
  const path = model.pathAnalytics;
  const weights = instruments.map(it => it.weight);
  const hhi = weights.every(valid) ? weights.reduce((sum, w) => sum + w ** 2, 0) : null;
  const effective = hhi && hhi > 0 ? 1 / hhi : null;
  const count = (n: number | null, places = 2) => valid(n) ? num(n, places) + t("개", "") : "—";
  const drawdown = path.maximumDrawdownPct.value;
  const observations = t("최근 " + p.observationCount + "개 관측 기준", p.observationCount + " observations");
  return <>
    <header className={styles.kicker}>
      <h3>{t("위험과 분산", "Risk and diversification")}</h3>
      {(partial || down) && <small>{partial && t("일부 포함", "Partial")}{partial && down && " · "}{down && t("전체 " + p.observationCount + "개 관측", "All " + p.observationCount + " returns")}</small>}
    </header>
    {valid(effect) && <p className={styles.takeaway}>
      {Math.abs(effect) < .05 ? t("나눠 담은 효과가 거의 없어요", "Little change in volatility") : <>
        {t("나눠 담아서 변동성이 ", "Portfolio volatility is ")}
        <strong data-increase={effect < 0}>{pct(Math.abs(effect))}</strong>
        {effect > 0 ? t(" 줄었어요", " lower") : t(" 늘었어요", " higher")}
      </>}
    </p>}
    <dl className={styles.tiles}>
      <Reading title={t("변동성", "Volatility")} value={pct(vol * 100)} caption={t("연환산", "Annualized")}/>
      <Reading title={t("최대 낙폭", "Max drawdown")} value={pct(drawdown)} caption={t("고점 대비", "From peak")}/>
      <Reading title={t("실질 분산", "Effective holdings")} value={count(enb, 1)} caption={t(instruments.length + "종목 중", "of " + instruments.length)}/>
    </dl>
    <details className={styles.basis}>
      <summary>{t("계산 근거", "Metrics and calculations")}</summary>
      <div className={styles.breakdown}>
        <h4>{t("변동성", "Volatility")}</h4>
        <p>{t("서로 다른 움직임이 변동성을 낮출 수 있어요.", "Diverging returns can reduce volatility.")}</p>
        <Bar label={t("종목 가중평균", "Weighted")} value={base} limit={limit} display={pct(base * 100, 2)} tone="muted"/>
        <Bar label={t("내 포트", "Portfolio")} value={vol} limit={limit} display={pct(vol * 100, 2)} tone="ink"/>
        <h4>{t("실질 분산 종목 수", "Effective holdings")}</h4>
        <p>{t("비중이 쏠릴수록 실질 종목 수가 줄어요.", "Concentration lowers the effective count.")}</p>
        <Bar label={t("금액 기준", "Weights")} value={effective} limit={instruments.length} display={count(effective)} tone="blue"/>
        <Bar label={t("위험 기준", "Risk (ENB)")} value={enb} limit={instruments.length} display={count(enb)} tone="ink"/>
        <p>{valid(enb) ? t("위험 기준(ENB)은 기여도 절댓값으로 계산해요.", "ENB uses absolute contributions.") :
          t("위험 분산 수를 계산할 자료가 부족해요.", "Insufficient data to estimate effective bets.")}</p>
        <dl>
          <div><dt>{t("집중도 HHI · 비중 제곱 합", "HHI · sum of squared weights")}</dt><dd>{valid(hhi) ? Math.round(hhi * 10000).toLocaleString(locale) : "—"}</dd></div>
          <div><dt>{t("최대 낙폭", "Max drawdown")}</dt><dd>{pct(drawdown, 2)}</dd></div>
          {valid(p.sharpe.value) && <div><dt>{t("샤프 지수", "Sharpe ratio")}</dt><dd>{num(p.sharpe.value)}</dd></div>}
          {path.benchmarkBetas.map(b => <div key={b.id}><dt>{b.label + t(" 베타", " beta")}</dt><dd>{num(b.beta.value)}</dd></div>)}
        </dl>
        <p>{observations}{p.sharpe.reason === "risk_free_evidence_not_supplied" && t(" · 무위험금리 미확인으로 샤프 지수 제외", " · No risk-free rate for Sharpe ratio")}</p>
      </div>
    </details>
  </>;
}

const initialRows = 5;
const metrics = ["share", "gap", "volatility", "signed"] as const;

function metricLabel(value: number | null, metric: RiskMetric, points: string) {
  if (!valid(value)) return "—";
  const sign = (metric === "gap" || metric === "signed") && pointSign(value) > 0 ? "+" : "";
  return sign + num(value, 1) + (metric === "gap" ? points : "%");
}

function metricValue(item: PortfolioRiskInstrumentMetrics, metric: RiskMetric) {
  switch (metric) {
    case "gap": return valid(item.weight) && valid(item.absoluteRiskSharePct)
      ? item.absoluteRiskSharePct - item.weight * 100 : null;
    case "volatility": return valid(item.volatilityAnnualized) ? item.volatilityAnnualized * 100 : null;
    case "signed": return item.signedRiskContributionPct;
    case "share": return item.absoluteRiskSharePct;
  }
}

export function RiskDetails({ model, metric, select, picker: Picker }: {
  model: PortfolioRiskReadModel; metric: RiskMetric; select: (v: RiskMetric) => void; picker: typeof RiskPicker;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const { instruments, portfolio } = model.calculation;
  if (!portfolio || !instruments.length) return null;
  const signed = metric === "signed", gap = metric === "gap";
  const labels = [t("위험 비중", "Risk share"), t("투자 비중 대비", "vs weight"), t("개별 변동성", "Volatility"), t("부호 포함", "Signed")];
  const rows = instruments.map(item => ({
    key: item.instrumentKey, value: metricValue(item, metric),
    name: instrumentLabel({ ...item, name: item.names.find(n => n.trim() && n.trim() !== item.ticker) }),
  }));
  rows.sort((a, b) => difference(b.value) - difference(a.value));
  const top = rows[0];
  const limit = Math.max(gap ? 10 : signed ? 1 : 25, ...rows.map(row => difference(row.value)));
  return <section className="riskBars" data-signed={signed}>
    <header className={styles.kicker}><h3>{t("위험 기여도", "Risk contribution")}</h3>
      <Picker choices={labels} value={metrics.indexOf(metric)} select={index => select(metrics[index])}
        label={t("위험 기여도 기준", "Contribution basis")}/>
    </header>
    {metric === "share" && valid(top.value) && <p className={styles.takeaway}>
      {top.name}{t("의 위험 비중은 ", " accounts for ")}<strong>{pct(top.value, 0)}</strong>{t("예요", " of risk")}
    </p>}
    {!valid(top.value) ? <p>{t("이 지표를 계산할 자료가 부족해요.", "Metric unavailable.")}</p> :
      signed ? <p>{t("왼쪽은 변동성 감소, 오른쪽은 증가를 뜻해요.", "Left reduces volatility. Right increases it.")}</p> :
      gap ? <p>{t("위험 비중에서 분석 종목 내 투자 비중을 뺀 차이예요.", "Absolute risk share less portfolio weight for the included holdings.")}</p> :
      metric === "volatility" && <p>{t("종목별 연환산 변동성이에요.", "Annualized volatility by holding.")}</p>}
    <div className={styles.chart}>
      {(expanded ? rows : rows.slice(0, initialRows)).map(({ key, name, value }, index) =>
        <Bar key={key} label={name} value={value} limit={limit} centered={signed || gap} tone={index ? "soft" : "blue"}
          display={metricLabel(value, metric, t("%p", " pp"))}/>)}
    </div>
    {rows.length > initialRows && <Button variant="bare" type="button" className={styles.more} aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>
      {expanded ? t("접기", "Show less") : t("나머지 " + (rows.length - initialRows) + "종목 보기", "Show " + (rows.length - initialRows) + " more")}
    </Button>}
  </section>;
}


export function Exposure({ rows, state, markets }: RiskProps) {
  const { t } = useI18n();
  const labels = { overseas: t("해외 상장", "Overseas listings"), domestic: t("국내 상장", "Korean listings"),
    gold: t("금현물", "Spot gold"), unknown: t("시장 미확인", "Unknown market") };
  const currencies = new Map<string, number>();
  const instruments = new Map<string, { key: string; name: string; weight: number }>();
  for (const row of rows) {
    if (!valid(row.weight) || row.weight <= 0) continue;
    const currency = row.nativeCurrency || t("통화 미확인", "Unknown currency");
    currencies.set(currency, (currencies.get(currency) ?? 0) + row.weight);
    const key = row.market && row.nativeCurrency && row.ticker ? JSON.stringify([row.market, row.nativeCurrency, row.ticker.toUpperCase()]) : row.key;
    instruments.set(key, { key, name: instrumentLabel(row), weight: (instruments.get(key)?.weight ?? 0) + row.weight });
  }
  const ordered = [...instruments.values()].sort((a,b) => b.weight - a.weight);
  const largest = ordered[0];
  return <section className="riskStats weights">
    <header><h3>{t("집중도와 노출", "Concentration and exposure")}</h3>
      <small>{state === "partial" ? t("확인 소계 기준", "Confirmed subtotal") : t("평가액 기준", "By holding value")}</small></header>
    {largest ? <>
      <div className={styles.segments} aria-hidden="true">{ordered.map((it,i) =>
        <i key={it.key} style={{ flex: it.weight, opacity: Math.max(.28, 1 - i * .115) }}/>)}</div>
      <div className={styles.largest}><span>{t("가장 큰 비중", "Largest")}</span><b className={styles.name}>{largest.name} · {pct(largest.weight)}</b></div>
      <div className={styles.exposure}>
        {markets.map(m => <div key={m.key}><span>{labels[m.key]}</span><b>{pct(m.share)}</b></div>)}
        {[...currencies].map(([currency, weight]) => <div key={currency}><span>{currency}{t(" 표시 자산", " denominated")}</span><b>{pct(weight)}</b></div>)}
      </div>
      <p>{t("표시 통화와 실제 환율 노출은 다를 수 있어요.", "Currency denomination and FX exposure may differ.")}</p>
    </> : <HoldingReadStatus state={state} className="riskNote"/>}
  </section>;
}

export function Targets({ rows, state, read, view, context, actions }: RiskProps & { actions?: ReactNode }) {
  const { t } = useI18n();
  const targets = view.domain?.planning?.targets;
  const ready = targets?.state === "ready" && targets.provenance?.scopeKey === context.scope && targets.provenance.serviceDate === read?.serviceDate;
  // The approved projection includes targets not yet held. Never compare targets
  // with weights in a subtotal or with a different valuation basis.
  const positions = ready ? targets.rows.map(row => ({
    key: row.key, label: instrumentLabel(row), account: row.account, current: row.currentWeightPct,
    target: row.effectiveTargetPct, delta: row.driftPct,
  })) : rows.map(row => ({
    key: row.key, label: instrumentLabel(row), account: row.account, current: row.weight,
    target: view.domain ? null : row.target,
    delta: !view.domain && valid(row.target) && valid(row.weight) ? row.weight - row.target : null,
  }));
  const labels = new Set<string>(), duplicates = new Set<string>();
  for (const row of positions) {
    if (labels.has(row.label)) duplicates.add(row.label);
    labels.add(row.label);
  }
  positions.sort((a,b) => difference(b.delta) - difference(a.delta));
  return <section className="targetList">
    <header><h3>{t("목표와 현재 비중", "Target vs current")}</h3>{actions}</header>
    {view.domain && !ready && <p>{state === "partial" ? t("확인한 평가 소계 내 비중이에요. 전체 평가액 확인 후 목표와 비교할 수 있어요.", "Subtotal weights only. Comparison requires a complete valuation.")
      : t("비교 가능한 승인 목표를 확인할 수 없어요.", "No verified targets for comparison.")}</p>}
    {positions.length > 0 && <div className={styles.scroll}>
      <table><thead><tr>{[t("종목","Asset"), t("목표","Target"), t("현재","Current"), t("차이","Gap")].map(v => <th key={v}>{v}</th>)}</tr></thead>
        <tbody>{positions.map(row => <tr key={row.key}>
          <th scope="row" className={styles.name}>{row.label}{duplicates.has(row.label) && <small> · {row.account}</small>}</th>
          <td>{pct(row.target)}</td><td>{pct(row.current)}</td>
          <td data-sign={valid(row.delta) ? pointSign(row.delta) : undefined}>{valid(row.delta) ?
            (pointSign(row.delta) > 0 ? "+" : "") + num(row.delta, 1) + t("%p", " pp") : "—"}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </section>;
}
