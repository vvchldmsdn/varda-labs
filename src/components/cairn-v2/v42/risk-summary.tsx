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
const difference = (v: number | null) => valid(v) ? Math.abs(v) : -1;

function Reading({ title, value, caption }: { title: string; value: string; caption: string }) {
  return <div className="reading"><dt>{title}<small>{caption}</small></dt><dd>{value}</dd></div>;
}

function Strip({ title, value, limit }: { title: string; value: number; limit: number }) {
  return <div className="stripRow"><span>{title}</span>
    <i><i style={{ width: (limit > 0 ? value / limit * 100 : 0) + "%" }}/></i><b>{pct(value * 100, 2)}</b>
  </div>;
}

export function RiskSummary({ model, partial }: { model: PortfolioRiskReadModel; partial: boolean }) {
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
  const scales = [{ amount: effective, label: t("투자 비중", "Weights") }, { amount: enb, label: t("위험 기여", "Risk") }];
  return <>
      <header><h3>{t("위험과 분산", "Risk and diversification")}</h3>
        <small>{partial && t("일부 포함 · ", "Partial · ")}{t("전체 " + p.observationCount + "개 관측 기준", "All " + p.observationCount + " returns")}</small>
      </header>
      <div className="riskCompare">
        <div className="pairLine"><span>{t("연환산 변동성", "Annualized volatility")}</span>
          {valid(effect) && <b>{num(Math.abs(effect), 1) === "0.0"
            ? t("차이 0.0%", "0.0% difference")
            : pct(Math.abs(effect)) + (effect > 0 ? t(" 감소", " lower") : t(" 증가", " higher"))}</b>}
        </div>
        <Strip title={t("종목 가중평균", "Weighted")} value={base} limit={limit}/>
        <Strip title={t("내 포트", "Portfolio")} value={vol} limit={limit}/>
      </div>
      <dl>
        <Reading title={t("최대 낙폭", "Max drawdown")} value={pct(model.pathAnalytics.maximumDrawdownPct.value, 2)}
          caption={t("고점에서 가장 깊게 하락한 폭", "Largest decline from a peak")}/>
      </dl>
      <div className="effectiveRisk">
        <div className="pairLine"><span>{t("실질 분산 종목 수", "Effective holdings")}</span>
          <small>{instruments.length}{t("종목 포함", " included")}</small></div>
        {scales.map(({ amount, label }) => <div key={label} className="effectiveRow">
          <span>{label}</span>
          <div className="enbScale" aria-hidden="true">{valid(amount) && instruments.map((item, i) =>
            <i key={item.instrumentKey}><i style={{ width: Math.min(1, Math.max(0, amount - i)) * 100 + "%" }}/></i>)}</div>
          <b>{count(amount, 1)}</b>
        </div>)}
        {!valid(enb) && <p>{t("위험 분산 수를 계산할 자료가 부족해요.", "Insufficient data to estimate effective bets.")}</p>}
        <details className="riskMore">
          <summary>{t("분산 지표 뜻과 계산 기준", "Metrics and calculations")}</summary>
          <dl>
            <Reading title={t("유효 종목 수", "Effective holdings")} value={count(effective)}
              caption={t("같은 집중도로 투자금을 균등 배분한 종목 수", "How evenly the capital is invested.")}/>
            <Reading title={t("위험 분산 수 ENB", "Effective bets (ENB)")} value={count(enb)}
              caption={t("위험을 균등하게 나눈 종목 수 · 기여도 절댓값 기준", "Based on absolute risk contributions.")}/>
            <Reading title={t("집중도 HHI", "HHI")} value={valid(hhi) ? Math.round(hhi * 10000).toLocaleString(locale) : "—"}
              caption={t("투자 비중(%)의 제곱 합 · 균등 비중 ", "Sum of squared percentage weights · Equal weights ") + Math.round(10000 / instruments.length).toLocaleString(locale) + t(" · 한 종목 10,000", " · One holding 10,000")}/>
            {valid(p.sharpe.value) && <Reading title={t("샤프 지수", "Sharpe ratio")} value={num(p.sharpe.value)}
              caption={t("위험 한 단위당 초과수익", "Excess return per unit of risk")}/>}
            {path.benchmarkBetas.map(b => <Reading key={b.id} title={b.label + t(" 베타", " beta")} value={num(b.beta.value)}
              caption={t("지수 움직임에 대한 민감도", "Sensitivity to benchmark movements")}/>)}
          </dl>
          {p.sharpe.reason === "risk_free_evidence_not_supplied" && <p>{t("무위험금리 자료가 없어 샤프 지수는 생략했어요.", "Sharpe ratio omitted because the risk-free rate is missing.")}</p>}
        </details>
      </div>
  </>;
}

export function RiskDetails({ model, signed, setSigned, picker: Picker }: {
  model: PortfolioRiskReadModel; signed: boolean; setSigned: (v: boolean) => void; picker: typeof RiskPicker;
}) {
  const { t } = useI18n();
  const { instruments, portfolio } = model.calculation;
  if (!portfolio || !instruments.length) return null;
  const risk = (item: PortfolioRiskInstrumentMetrics) => signed ? item.signedRiskContributionPct : item.absoluteRiskSharePct;
  const name = (row: PortfolioRiskInstrumentMetrics) => instrumentLabel({ ...row, name: row.names.find(n => n.trim() && n.trim() !== row.ticker) });
  const sorted = instruments.toSorted((a,b) => (risk(b) ?? -Infinity) - (risk(a) ?? -Infinity));
  const top = Math.max(1, ...sorted.map(it => difference(risk(it))));
  return <section className="riskBars" data-signed={signed}>
      <header><h3>{t("위험 기여도", "Risk contribution")}</h3>
        <Picker choices={[t("절대 비중", "Absolute"), t("부호 포함", "Signed")]} value={signed} select={setSigned}
          label={t("위험 기여도 기준", "Contribution basis")}/></header>
      <p>{!valid(risk(sorted[0])) ? t("위험 기여를 계산할 수 없어요.", "Contributions unavailable.") :
        signed ? t("왼쪽은 변동성 감소, 오른쪽은 증가를 뜻해요.", "Left reduces volatility. Right increases it.")
          : t(name(sorted[0]) + "의 위험 기여가 가장 커요.", name(sorted[0]) + " contributes the most risk.")}</p>
      {sorted.map(it => {
        const v = risk(it);
        return <div className="riskLine" key={it.instrumentKey}><b className={styles.name}>{name(it)}</b>
          <span>{valid(v) && <i data-neg={v < 0} style={{ width: Math.abs(v) / top * (signed ? 50 : 100) + "%" }}/>}</span><b>{pct(v)}</b></div>;
      })}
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
      <div className="weightScale" aria-hidden="true">{ordered.map((it,i) =>
        <i key={it.key} style={{ flex: it.weight, opacity: Math.max(.25, 1 - i * .105) }}/>)}</div>
      <div className="pairLine"><span>{t("가장 큰 비중", "Largest")}</span><b className={styles.name}>{largest.name} · {pct(largest.weight)}</b></div>
      <div className="marketFacts">
        {markets.map(m => <div key={m.key}><span>{labels[m.key]}</span><b>{pct(m.share)}</b></div>)}
        {[...currencies].map(([currency, weight]) => <div key={currency}><span>{currency}{t(" 표시 자산", " denominated")}</span><b>{pct(weight)}</b></div>)}
      </div>
      <p>{t("표시 통화와 실제 환율 노출은 다를 수 있어요.", "Currency denomination and FX exposure may differ.")}</p>
    </> : <HoldingReadStatus state={state} className="riskNote"/>}
  </section>;
}

export function Targets({ rows, state, read, view, context }: RiskProps) {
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
  return <section className="targetList"><h3>{t("목표와 현재 비중", "Target vs current")}</h3>
    {view.domain && !ready && <p>{state === "partial" ? t("확인한 평가 소계 내 비중이에요. 전체 평가액 확인 후 목표와 비교할 수 있어요.", "Subtotal weights only. Comparison requires a complete valuation.")
      : t("비교 가능한 승인 목표를 확인할 수 없어요.", "No verified targets for comparison.")}</p>}
    {positions.length > 0 && <div className={styles.scroll}>
      <table><thead><tr>{[t("종목","Asset"), t("목표","Target"), t("현재","Current"), t("차이","Gap")].map(v => <th key={v}>{v}</th>)}</tr></thead>
        <tbody>{positions.map(row => <tr key={row.key}>
          <th scope="row" className={styles.name}>{row.label}{duplicates.has(row.label) && <small> · {row.account}</small>}</th>
          <td>{pct(row.target)}</td><td>{pct(row.current)}</td>
          <td data-sign={valid(row.delta) ? Math.sign(row.delta) : undefined}>{valid(row.delta) ?
            (row.delta >= .05 ? "+" : "") + num(row.delta, 1) + t("%p", " pp") : "—"}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </section>;
}
