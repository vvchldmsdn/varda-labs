"use client";

import { useState } from "react";
import { Button, Input, Select } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { requiredMarketSteps, type SimulationRead } from "@/lib/cairn-v2/simulation-contract";
import type { BetaContext } from "@/lib/cairn-v2/navigation";
import css from "./forecast.module.css";

export type VerificationProps = {
  read: SimulationRead; name?: string; change: (context: BetaContext) => void;
};
const pct = (n: number) => n.toLocaleString("ko-KR", { maximumFractionDigits: 2, signDisplay:"exceptZero" })+"%";

export function Verification({ read, name, change }: VerificationProps) {
  const { t } = useI18n();
  const [future, setFuture] = useState(false);
  const [index, select] = useState<number>();
  const [money, setMoney] = useState(false);
  const [forecastMoney, setForecastMoney] = useState(false);
  const context = read.context;
  const period = read.periods;
  const history = read.personalHistory;
  const coverage = read.economic?.coverage ?? read.model?.execution.coverage;
  const source = read.economic?.source ?? read.model?.execution.source;
  const percentage = coverage?.modeledCurrentValuePct;
  const execution = read.economic?.result ?? read.model?.execution;
  const available = execution?.status === "ready" && !!read.resultIdentity;
  const bands = available ? execution.bands : [];
  const steps = requiredMarketSteps(context.model);
  const active = read.scopes.find(s=>s.key===context.scope)?.label;
  // Only the modeled portion belongs to the normalized forecast bands.
  const startKrw = coverage?.modeledCurrentValueKrw;
  const canConvert = startKrw!=null && Number.isFinite(startKrw) && startKrw>0 && bands.length>0;
  const amount = future ? forecastMoney && canConvert : money;
  const setAmount = future ? setForecastMoney : setMoney;
  const forecastValue = (indexValue:number) => amount && canConvert ? indexValue*startKrw/100 : indexValue-100;
  const points = future ? bands.map(b => ({label:b.stepIndex+t("단계"," steps"),
    value:forecastValue(b.p50), amount:null,
    estimated:true, low:forecastValue(b.p10), high:forecastValue(b.p90)})) :
    (history?.points ?? []).map(p => ({label:p.date.replaceAll("-","."), value:p.returnPct,
      amount:p.valueKrw, estimated:p.estimated, low:null, high:null}));
  const cursor = Math.min(index ?? Infinity, points.length-1);
  const current = points[cursor];
  const values = points.map(p=>!future && amount ? p.amount : p.value);
  const valid = values.flatMap((n,i)=>n==null || !Number.isFinite(n) ? [] : [n, ...(future ? [points[i].low!,points[i].high!] : [])]);
  const min = Math.min(...valid), max = Math.max(...valid);
  const baseline = future && amount && canConvert ? startKrw : 0;
  const x = (i:number) => points.length===1 ? 170 : 7+326*i/(points.length-1);
  const y = (v:number) => max === min ? 88 : 165-152*(v-min)/(max-min);
  const path = values.map((v,i)=>v==null ? "" : (values[i-1]==null?"M":"L")+x(i)+" "+y(v)).join(" ");
  const band = future && bands.length ? points.map((p,i)=>x(i)+","+y(p.high!)).concat(
    points.map((p,i)=>x(i)+","+y(p.low!)).reverse()).join(" ") : null;
  const selected = values[cursor];
  const display = (n:number | null) => n == null ? "—" :
    n.toLocaleString("ko-KR",{maximumFractionDigits:0}) + t("원"," KRW");
  const busy = read.state === "loading";
  const blocked = context.mode!=="domain" || read.state === "unauthorized";
  const lookback = steps ?? period?.marketSteps ?? String(context.marketSteps ?? 90);
  const horizon = period?.horizon ?? String(context.horizon ?? 63);
  const marketDate = source?.lastServiceDate ?? period?.marketEnd;
  const periodChoice = (title:string, key:"marketSteps"|"horizon", options:number[], value:string|number, fixed=false) => {
    const unit = key==="marketSteps" ? t("구간"," steps") : t("단계"," steps");
    return <div className="toolPicker54">
      <small>{title}</small>
      <b aria-hidden>{value}{unit}
        {!fixed && <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
          <path d="m2 4 4 4 4-4" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round"/>
        </svg>}
      </b>
      <Select presentation="bare" aria-label={title} disabled={fixed} value={value}
        onChange={e=>{select(undefined);change({...context,[key]:e.target.value});}}>
        {options.map(n=><option key={n} value={n}>{n}{unit}</option>)}
      </Select>
    </div>;
  };
  const hasHistory = history?.points.length;
  const metric = future ? amount ? t("변동 종목 평가액 중앙값","Modeled median value") : t("변동 종목 수익률 중앙값","Modeled median return") :
    amount ? t("평가액","Value") : t("저장 수익률","Recorded return");
  const format = (n:number) => amount ? display(n) : pct(n);
  const reading = selected==null ? "—" : format(selected);
  const lower = current?.low, upper = current?.high;
  const range = future && lower!=null && upper!=null ? format(lower)+" ~ "+format(upper) : null;
  const pathCount = available && execution.assumptions ? execution.assumptions.pathCount.toLocaleString("ko-KR") : null;
  const hasExclusions = !future && history && (history.excludedDays>0 || history.points[cursor]?.exclusions.length);
  return <div className={css.root}>
    <div className={css.tabs}>
      <div>{[t("과거와 비교","Compare history"),t("새 예측","New forecast")].map((title,i)=>
        <Button variant="bare" type="button" key={title} aria-pressed={future===!!i}
          onClick={()=>{setFuture(!!i);select(undefined);}}>{title}</Button>)}</div>
      <small>{active}</small>
    </div>
    {blocked ? <p role="status">{t("실제 계좌를 조회해 주세요.","Load your own account.")}</p> :
    busy ? <p role="status">{t("조회 중…","Loading…")}</p> : <div className={css.body}>
      <div>
        {future ? <>
          <p className={css.intro}>{name && <><b>{name}</b> · </>}{t("현재 구성을 유지하면 어떻게 될까요?","What if current holdings stay unchanged?")}</p>
          <div className={css.options}>
            <div><small>{t("시장 기준일","Market date")}</small><b>{marketDate?.replaceAll("-",".") ?? "—"}</b></div>
            {periodChoice(t("참고한 과거","Lookback"),"marketSteps",[90,252,504],lookback,!!steps)}
            {periodChoice(t("예측 기간","Horizon"),"horizon",[63,126],horizon)}
          </div>
        </> : <p className={css.intro}><b>{t("개인 예측 채점 보류","Account scores pending")}</b>
          {hasHistory ? t(" · 계좌에 저장된 평가 기록이에요."," · Showing recorded account history.") :
            t(" · 저장된 평가 기록이 부족해요."," · Insufficient recorded history.")}</p>}
        {current && valid.length ? <>
          <div className={css.reading}>
            <div>{current.label} · {metric}</div>
            {future && canConvert ? <Button type="button" variant="bare" onClick={()=>setForecastMoney(!amount)}
              aria-label={reading+" · "+(amount?t("수익률로 전환","Show return"):t("평가액으로 전환","Show value"))}>
              <b>{reading}</b>
            </Button> : <b>{reading}</b>}
            {future ? <span>{t("고정·제외 자산 미반영","Excludes fixed and omitted holdings")}</span> :
              <span>{current.estimated && t("추정 · ","Estimated · ")}{amount ? current.value==null?"—":pct(current.value) : display(current.amount)}</span>}
          </div>
          <div className={css.chart}>
            <svg viewBox="0 0 340 178" preserveAspectRatio="none" aria-hidden="true">
              {band && <polygon fill="currentColor" fillOpacity=".12" stroke="currentColor" strokeOpacity=".32"
                strokeWidth=".9" vectorEffect="non-scaling-stroke" points={band}/>}
              {min<baseline && max>baseline && <line x1={x(0)} x2={x(points.length-1)} y1={y(baseline)} y2={y(baseline)}
                stroke="var(--line54)" strokeDasharray="3 4" vectorEffect="non-scaling-stroke"/>}
              <path d={path} stroke={future?"currentColor":"var(--mobile-ink)"} strokeWidth={future?1.55:1.9}
                strokeDasharray={future?"5 4":undefined} fill="none" vectorEffect="non-scaling-stroke"
                strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
            <span aria-hidden className={css.trace} style={{left:x(cursor)/340*100+"%"}}>
              {selected!=null && <i style={{top:y(selected)/178*100+"%",background:future?"currentColor":"var(--mobile-ink)"}}/>}
            </span>
            {points.length>1 && <Input presentation="bare" type="range" min={0} max={points.length-1} value={cursor}
              aria-label={t("그래프 시점","Chart position")} aria-valuetext={current.label+" · "+reading+(range?" · "+t("가운데 80% ","Middle 80% ")+range:"")}
              onChange={e=>select(Number(e.target.value))}/>}
          </div>
          <div className={css.ends}>
            <span>{future && bands[0].stepIndex===0 && marketDate ? marketDate.replaceAll("-",".") : points[0].label}</span>
            {future && <span>{bands[cursor].stepIndex} / {bands.at(-1)?.stepIndex}{t("단계"," steps")}</span>}
            {points.length>1 && <span>{points.at(-1)?.label}</span>}
          </div>
          <div className={css.legend}>
            {future ? <><span><i className={css.median}/>{t("예측 중앙값","Median")}</span>
              <span><i className={css.band}/>{t("예측 범위","Forecast range")}</span></> :
              <span><i/>{t("저장된 평가 기록","Recorded history")}</span>}
          </div>
          {range && <div className={css.values}>
            <div><b>{t("예측 범위","Forecast range")}</b>
              <small>{pathCount ? t(`예측 ${pathCount}개 중 가운데 80%`,`Middle 80% of ${pathCount} paths`) : t("가운데 80%","Middle 80%")}</small>
            </div>
            <span>{range}</span>
          </div>}
        </> : <p className={css.empty} role="status">{t("이 조건으로 표시할 자료가 부족해요.","Not enough observations.")}</p>}
        {!future && hasExclusions ? <small>
          {history.excludedDays>0 && t(`합계 제외 ${history.excludedDays}일 · `,`${history.excludedDays} days excluded · `)}
          {history.points[cursor]?.exclusions.length ? t("선택일 제외 · ","Excluded · ")+history.points[cursor].exclusions.join(", ") : null}
        </small> : null}
        <div className={css.tools} role="group" aria-label={t("그래프 단위","Chart unit")}>
          {future && !canConvert && bands.length>0 && <small role="status">
            {t("시작 평가액이 없어 원화로 환산할 수 없어요.","A starting KRW value is unavailable.")}</small>}
          <Button type="button" variant="bare" aria-pressed={!amount} onClick={()=>setAmount(false)}>{t("수익률","Return")}</Button>
          <Button type="button" variant="bare" disabled={future && !canConvert} aria-pressed={amount} onClick={()=>setAmount(true)}>{t("평가액","Value")}</Button>
        </div>
      </div>
      <aside className={css.notice}>
        {future ? <>
          <h3>{t("어떤 종목을 반영했나요?","Which holdings are modeled?")}</h3>
          {percentage!=null && Number.isFinite(percentage) && <p>{t("변동 종목 기준","Modeled holdings")} · <strong>{percentage.toFixed(1)}%</strong>
            {percentage<100 && t(" 포함 · 고정·제외 자산 미반영"," included · excludes fixed and omitted holdings")}</p>}
          <p>{t("시뮬레이션 미리보기예요. 개인 예측 원본으로 저장하거나 채점하지 않아요.","Simulation preview only. It is not issued or scored as a personal forecast.")}</p>
        </> : <>
          <h3>{t("왜 아직 채점할 수 없나요?","Why is scoring pending?")}</h3>
          <p>{t("출발일의 보유 수량과 당시 예측 원본이 함께 확인돼야 비교할 수 있어요.","Scoring needs the original forecast and holdings at issue.")}</p>
        </>}
      </aside>
    </div>}
  </div>;
}
