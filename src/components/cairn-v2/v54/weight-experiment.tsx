"use client";

import {useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode} from "react";
import {Button, Field, Form, InfoDisclosure, Input, Select, Status} from "@/components/cairn-ui";
import {useI18n} from "@/components/i18n/locale-provider";
import {SIMULATION_BINDING_HEADER} from "@/lib/cairn-v2/home-simulation-read";
import type {WeightMethod, WeightPath, WeightReport, WeightResult, WeightSteps} from "@/lib/v54-weight-experiment";
import styles from "./weight-experiment.module.css";

type Props = {receipt:string; onBlocked:()=>void; scope:string; displayBinding?:string | null};
type Result = WeightResult | {status:"error" | "session"};
type Translate = (ko:string,en:string) => string;
const dateLabel = (value:string) => value.replaceAll("-", ".");
const pct = (ratio:number, signed = false) => ratio.toLocaleString("ko-KR", {
  style:"percent", minimumFractionDigits:2, maximumFractionDigits:2, signDisplay:signed ? "exceptZero" : "auto",
});
const tone = (n:number) => n > 0 ? "up" : n < 0 ? "down" : "flat";
const validAmount = (raw:string) => /^[1-9]\d{0,11}$/.test(raw);

function methods(t:Translate, count:number): Record<WeightMethod, [string,string,string?]> {
  const share = 1000 % count === 0 ? (100/count)+"%씩" : "같은 금액씩";
  return {
    current:[t("현재 비중","Current weights"),t("지금 비중대로 사서 유지","Buy and hold at current weights")],
    shares:[t("현재 수량","Current shares"),t("지금 수량을 출발일 종가와 환율로 평가하고 같은 투자금으로 비중을 맞췄어요.","Today's quantities valued at opening closes and FX, scaled to the same capital.")],
    target:[t("목표 비중","Target weights"),t("조회한 목표 비중으로 출발일에 매수해 보유해요.","Buy at the retrieved targets and hold.")],
    fundTarget:[t("목표 비중대로 추가","Target split"),t("매달 추가금을 조회한 목표 비중대로 나눠요.","Split each deposit using the retrieved targets.")],
    shortfall:[t("목표에 맞추기","Move toward target"),t("입금 후 목표 금액에 모자라는 만큼에 비례해 추가금을 나눠요.","Allocate deposits in proportion to shortfalls from the retrieved targets after the deposit.")],
    equal:[t("동일 비중","Equal weights"),t(`처음에 ${count}종목을 ${share} 샀다면?`,`What if you split the investment equally across ${count} assets?`),t("처음에만 같은 금액씩 투자","Start with equal amounts")],
    rebalance:[t("매월 동일 비중","Monthly rebalance"),t(`매달 ${count}종목의 비중을 같게 맞췄다면?`,"What if you rebalanced to equal weights each month?"),t("월초마다 종목별 금액을 같게 조정","Rebalance each month")],
    max:[t("수익률 1위","Top return"),t("직전 60구간 수익률 1위 조합을 골랐다면?","What if you chose the best prior return?"),t("시작 전 수익률이 가장 높았던 조합","Best prior return")],
    quiet:[t("변동 최소","Lowest volatility"),t("직전 60구간 가장 덜 출렁인 조합을 골랐다면?","What if you chose the lowest prior volatility?"),t("시작 전 등락이 가장 작았던 조합","Lowest prior volatility")],
    defense:[t("낙폭 최소","Smallest drawdown"),t("직전 60구간 고점에서 가장 적게 떨어진 조합을 골랐다면?","What if you chose the smallest prior drawdown?"),t("시작 전 고점에서 가장 적게 내린 조합","Smallest prior drawdown")],
    sharpe:[t("위험 대비 1위","Highest Sharpe"),t("직전 60구간 위험 대비 수익이 가장 좋았던 조합을 골랐다면?","What if you chose the highest prior Sharpe ratio?"),t("시작 전 샤프 비율이 가장 높았던 조합","Highest prior Sharpe ratio")],
    original:[t("보유 비율대로","Proportional"),t("입금 직전 비율대로 추가 매수","Add in proportion to holdings at each deposit")],
    split:[t("동일 비중","Equal split"),t("매달 추가 금액을 종목별로 똑같이 나눴다면?","What if you split each deposit equally?")],
    voo:[t("전액 VOO","All VOO"),t("매달 추가 금액을 모두 VOO에 넣었다면?","What if you put every deposit into VOO?")],
    kodex:[t("전액 KODEX 200","All KODEX 200"),t("매달 추가 금액을 모두 KODEX 200에 넣었다면?","What if you put every deposit into KODEX 200?")],
  };
}

export function WeightExperiment({scope,displayBinding,onBlocked,receipt}:Props) {
  const {t} = useI18n();
  return displayBinding ? <Experiment receipt={receipt} key={JSON.stringify([scope, displayBinding])} scope={scope} binding={displayBinding} onBlocked={onBlocked}/>
    : <Status>{t("계좌 범위를 다시 확인해 주세요.","Please check the account scope again.")}</Status>;
}

function Experiment({scope,binding,onBlocked,receipt}:{receipt:string; scope:string; binding:string; onBlocked:()=>void}) {
  const {t} = useI18n();
  const [method, choose] = useState<WeightMethod>();
  const [additional, add] = useState("");
  const periodButton = useRef<HTMLButtonElement>(null);
  const restoring = useRef(false);
  const [monthly,setMonthly] = useState(false);
  const [amount,setAmount] = useState("");
  const amountError = useId();
  const invalid = !!amount && !validAmount(amount);
  const [anchor,setAnchor] = useState("");
  const [submitted,setSubmitted] = useState(false);
  const [editing,setEditing] = useState(false);
  const conditions = useRef<HTMLButtonElement>(null);
  const submittedHere = useRef(false);
  const [steps,setSteps] = useState<WeightSteps>(126);
  const [retry,setRetry] = useState(0);
  const [read,setRead] = useState<{key:string; result:Result} | null>(null);
  const active = !monthly || (submitted && !!anchor && validAmount(amount));
  const query = new URLSearchParams({scope,steps:String(steps)});
  if (monthly) query.set("anchor",anchor);
  const url = "/beta/api/weight-experiment?" + query;
  const payment = monthly ? amount : "";
  // Refresh results without discarding the draft on a same-account re-read.
  const key = JSON.stringify([url,payment,retry,receipt]);
  const result = active && read?.key === key ? read.result : null;
  const showInputs = monthly && (editing || result?.status !== "ready");
  useLayoutEffect(() => {
    if (!result || !submittedHere.current) return;
    submittedHere.current = false;
    if (monthly && result.status === "ready") conditions.current?.focus({preventScroll:true});
  }, [monthly, result]);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const headers = new Headers({[SIMULATION_BINDING_HEADER]:binding});
    if (payment) headers.set("X-Cairn-Monthly-Krw",payment);
    async function load():Promise<Result> {
      const response = await fetch(url,{headers,signal:controller.signal,cache:"no-store",credentials:"same-origin"});
      if ([401,403,409].includes(response.status)) return {status:"session"};
      if (!response.ok) return {status:"error"};
      if (response.headers.get(SIMULATION_BINDING_HEADER) !== binding) return {status:"session"};
      return response.json();
    }
    void load().catch(():Result => ({status:"error"})).then(result => {
      if (controller.signal.aborted) return;
      if (result.status === "session") return onBlocked();
      setRead({key,result});
    });
    return () => controller.abort();
  },[active,binding,key,payment,url,onBlocked]);
  // Never retain a stale chart while the newly requested period loads.
  useLayoutEffect(() => {
    if (!restoring.current) return;
    if (document.activeElement === document.body || document.activeElement === periodButton.current) {
      periodButton.current?.focus({preventScroll:true});
    } else {
      restoring.current = false;
    }
    if (result || !active) restoring.current = false;
  }, [result, active, steps]);
  const periods = <div className={styles.periods} role="group" aria-label={t("비교 기간","Period")}>
    {([63,126,252] as const).map((n,i) => <Button variant="bare" type="button" key={n}
      ref={steps === n ? periodButton : undefined}
      onClick={() => { if (steps!==n) {restoring.current=true;setRead(null);setSteps(n);} }} aria-pressed={n === steps}>
      {[t("약 3개월","3 months"),t("약 6개월","6 months"),t("약 1년","1 year")][i]}
    </Button>)}
  </div>;
  const messages = {
    single:t("비중을 비교하려면 두 종목 이상이 필요해요.","At least two holdings are needed."),
    holdings:t("보유 종목 전체의 평가액과 종목 정보를 확인할 수 있어야 해요.","All holdings need verified values and listed instrument identities."),
    missing:t("비교에 필요한 조정 종가나 환율이 부족해요. 다른 기간을 선택해 보세요.","Adjusted closes or exchange rates are incomplete. Try another period."),
    anchor:t("당시 계좌의 종목과 평가액을 모두 확인할 수 없어요. 기록이 있는 다른 출발일을 선택해 주세요.","Complete verified positions are unavailable for this date. Choose another start date."),
    period:t("시장 마감 기록이 있고 비교 기간이 끝난 출발일을 선택해 주세요.","Choose a recorded market date with a complete observation period."),
    session:t("계좌나 로그인 상태가 바뀌었어요. 화면을 새로고침해 주세요.","The session or account changed. Refresh this page."),
    error:t("비중 실험을 불러오지 못했어요.","The comparison could not be loaded."),
  };
  return <section className={styles.root} aria-label={t("비중 실험","Weight experiment")}>
    <div className={styles.tabs}>
      <Button variant="bare" type="button" aria-pressed={!monthly} onClick={() => { if(monthly){setRead(null);setMonthly(false);} }}>{t("한 번에 투자","Lump sum")}</Button>
      <Button variant="bare" type="button" aria-pressed={monthly} onClick={() => {
        if (!monthly && !anchor && result?.status === "ready") setAnchor(result.dates[0]);
        if(!monthly){setRead(null);setMonthly(true);}
      }}>{t("매달 추가 투자","Monthly deposits")}</Button>
      {monthly && result?.status === "ready" ?
        <Button ref={conditions} className={styles.conditions} type="button" variant="bare"
          aria-expanded={showInputs} onClick={()=>setEditing(open=>!open)}>
          {showInputs ? t("접기","Hide") : t("조건 변경","Edit inputs")}
        </Button> : <span>{t("원화 모의 비교","KRW simulation")}</span>}
    </div>
    {showInputs && <Form className={styles.form} onSubmit={e => {
      e.preventDefault();
      submittedHere.current = true;
      setEditing(false);
      setSubmitted(true);
      setRetry(n => n + 1);
    }}>
      <Field label={t("출발일","Starting date")}><Input type="date" required value={anchor}
        onChange={e => {setAnchor(e.target.value);setSubmitted(false);}}/></Field>
      <Field label={t("월 추가금액 · 원","Monthly amount · KRW")}>
        <Input type="text" inputMode="numeric" required value={amount} autoComplete="off" placeholder={t("금액 입력","Amount")}
          aria-invalid={invalid} aria-describedby={invalid ? amountError : undefined}
          onChange={e => {setAmount(e.target.value.replaceAll(",",""));setSubmitted(false);}}/>
      </Field>
      <Button variant="primary" type="submit" disabled={!anchor || !validAmount(amount) || (active && !result)}>{t("비교하기","Compare")}</Button>
      {invalid && <small id={amountError} role="alert">{t("1~12자리 양의 정수를 입력해 주세요.","Enter a positive integer up to 12 digits.")}</small>}
    </Form>}
    {result?.status === "ready" ? <Comparison key={key} report={result} periods={periods} method={method} choose={choose} additional={additional} add={add}/> :
      <div className={styles.feedback}>
        {active ? <Status>{result ? messages[result.status] : t("보유 내역과 시장 자료를 확인하고 있어요.","Checking holdings and market history…")}</Status>
          : <p>{t("출발일에 보유한 종목에 다음 달부터 매월 같은 금액을 추가해요.","Invest the same amount each month in holdings verified at the start, beginning next month.")}</p>}
        {result && ["error","missing","holdings"].includes(result.status) &&
          <Button type="button" onClick={() => setRetry(n => n + 1)}>{t("다시 확인","Try again")}</Button>}
        {periods}
      </div>}
  </section>;
}

function Comparison({report,periods,method,choose,additional,add}:{
  report:WeightReport; periods:ReactNode; method?:WeightMethod;
  choose:(method:WeightMethod)=>void; additional:string; add:(value:string)=>void;
}) {
  const {t} = useI18n();
  const {dates,monthly,assets,paths,capital,trainedFrom,targetApproval} = report;
  const targetStamp=targetApproval && t("목표 승인 ","Target approval ")+targetApproval.revision+t("차 · "," · ")+
    new Date(targetApproval.approvedAt).toLocaleString("sv-SE",{timeZone:"Asia/Seoul"})+" KST";
  const labels = methods(t,assets.length);
  const [at,setAt] = useState(dates.length - 1);
  const primary = paths.slice(1).find(p => p.method === method) ?? paths[1];
  const chosen = primary.method;
  const extra = paths.slice(1).some(p=>p.method===additional && p.method!==chosen) ? additional : "";
  const base = paths[0];
  const lines = [primary,base,...paths.filter(p => p.method === extra && p.method !== chosen)];
  const diff = Math.round(primary.values[at]) - Math.round(base.values[at]);
  const gap = primary.returns[at] - base.returns[at];
  const gapText = (Math.abs(gap)*100).toFixed(2);
  const direction = Number(gapText) === 0 ? 0 : Math.sign(gap);
  const money = (v:number) => Math.round(v).toLocaleString("ko-KR") + t("원"," KRW");
  const select = (method:WeightMethod) => {choose(method); if (extra === method) add("");};
  const targetReason=report.targetIssue==="missing"?t("승인한 목표가 없어요.","No approved targets."):
    report.targetIssue==="unavailable"?t("목표를 조회하지 못했어요.","Target lookup failed."):
    t("유효한 목표와 비교 종목이 일치해야 해요.","Valid targets must cover the compared holdings.");
  const requested:WeightMethod[]=monthly?["fundTarget","shortfall","voo","kodex"]:["shares","target","max","quiet","defense","sharpe"];
  const unavailable=requested.filter(m=>!paths.some(p=>p.method===m)).map(m=>labels[m][0]+" · "+(
    ["fundTarget","shortfall","target"].includes(m)?targetReason:
    m==="shares"?t("수량·출발 종가·환율 또는 주식 분할 확인이 필요해요.","Quantities, opening prices, FX or splits need verification."):
    monthly?t("출발일에 보유하지 않았어요.","Not held on the starting date."):
    trainedFrom?t("변동성이 없어 비율을 계산할 수 없어요.","No volatility to compute this ratio."):
      t("출발 직전 60구간의 수익률이 필요해요.","Requires 60 prior returns.")));
  if(monthly)unavailable.push(t("당시 추천 · 출발일별로 저장한 추천 기록이 필요해요.","Past recommendations require dated archives."));
  const extraLine=<Field presentation="bare">{t("비교 방법 추가","Add a line")}
    <Select presentation="bare" aria-label={t("비교 방법 추가","Add a line")} value={extra} onChange={e => add(e.target.value)}>
      <option value="">{t("없음","None")}</option>
      {paths.slice(1).filter(p => p.method !== chosen).map(p => <option key={p.method} value={p.method}>{labels[p.method][0]}</option>)}
    </Select>
  </Field>;
  return <div className={styles.layout}>
    <aside className={styles.methods}>
      <span>{t(`${labels[base.method][0]}${monthly?"와":"과"} 비교할 방법`,`Compare against ${labels[base.method][0]}`)}</span>
      {paths.slice(1).map(path => <Button variant="bare" type="button" key={path.method}
        onClick={() => select(path.method)} aria-pressed={chosen === path.method}>
        {labels[path.method][0]}<small>{labels[path.method][2] ?? labels[path.method][1]}</small>
      </Button>)}
      {extraLine}
      {unavailable.map(name => <div key={name}>{name}</div>)}
    </aside>
    <div className={styles.main}>
      <div className={styles.head}>
        <span className="toolPicker54">
          <strong>{labels[chosen][0]}</strong>
          <Select presentation="bare" aria-label={t("비교 방법","Comparison method")} value={chosen}
            onChange={e => select(e.target.value as WeightMethod)}>
            {paths.slice(1).map(p => <option key={p.method} value={p.method}>{labels[p.method][0]}</option>)}
            {unavailable.map(name => <option disabled key={name}>{name}</option>)}
          </Select>
          <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4">
            <path d="m4 6 4 4 4-4"/>
          </svg>
        </span>
        <p>{labels[chosen][1]}</p>
        {report.fountExcluded && !report.coverage?.exclusions.includes("FOUNT") && <p>{t("FOUNT는 비교 금액과 비중 계산에서 제외했어요.","FOUNT excluded from capital and weight calculations.")}</p>}
        {report.goldExcluded && report.coverage && <p>{monthly ? t("출발일 평가액 중 상장 종목 비중","Listed share of opening value") : t("비교 기준액 중 상장 종목 비중","Listed share of the comparison basis")} {pct(report.coverage.includedRatio)}</p>}
        {report.coverage?.estimated&&<p>{t("출발일 평가에 추정치가 포함된 모의 비교예요.","Simulated using estimated opening records.")}</p>}
        {!!report.coverage?.exclusions.length&&<p>{t("비교 제외","Excluded from comparison")} · {report.coverage.exclusions.join(", ")}</p>}
        {targetApproval&&lines.some(p=>["target","shortfall","fundTarget"].includes(p.method))&&
          <small>{targetStamp}<br/>{t("과거에 적용한 모의 결과 · 목표 적용 시작일 ","Projected back · Target effective date ")}{dateLabel(targetApproval.effectiveDate)}</small>}
        <div className={styles.hero}><b data-tone={tone(diff)}>{money(Math.abs(diff))}</b>
          {diff > 0 ? t("더 많아요","more") : diff < 0 ? t("더 적어요","less") : t("차이가 없어요","difference")}</div>
        <small>{monthly ? t(`매달 ${money(monthly)}씩 보유 비율대로 넣었을 때와 비교`,`Compared with adding ${money(monthly)} proportionally each month`) :
          t("지금 비중대로 샀을 때와 비교","Compared with buying at current weights")}</small>
      </div>
      <div className={styles.mobileExtra}>{extraLine}</div>
      <Chart key={chosen + extra} labels={labels} dates={dates} at={at} setAt={setAt} lines={lines}/>
      {periods}
      <div className={styles.details}>
        <table><thead><tr><th>{dateLabel(dates[at])}</th><th>{t("평가액","Value")}</th><th>{t("수익률","Return")}</th></tr></thead>
          <tbody>{lines.map((p,i) => <tr key={p.method}><th><i data-series={i}/>{labels[p.method][0]}</th>
            <td>{money(p.values[at])}</td><td>{pct(p.returns[at],true)}</td></tr>)}</tbody></table>
        <p className={styles.gap}>{t(`수익률은 ${labels[base.method][0]}${direction?"보다":monthly?"와":"과"}`,`Return vs. ${labels[base.method][0]}`)}{" "}
          <b data-tone={tone(direction)}>{direction===0 ? t("같아요.","Unchanged.") :
            gapText+"%p "+(direction>0?t("높아요.","higher."):t("낮아요.","lower."))}</b></p>
        <h3>{t("무엇을 비교했나요?","What is being compared?")}</h3>
        <p>{monthly
          ? t(`출발 당시 보유액 ${money(capital)}에서 시작해 월초 첫 관측일에 ${money(monthly)}씩 총 ${report.payments.length}회 넣었어요. 수익률에서 입금 영향을 제외했어요.`,
              `Started with ${money(capital)} held on the selected date. Added ${money(monthly)} on the first observation of each month, ${report.payments.length} times. Returns exclude deposits.`)
          : t(`같은 ${assets.length}종목에 ${money(capital)}을 투자했어요. 기준선은 지금의 비중대로 산 뒤 그대로 보유한 결과예요.`,
              `Each simulation invested ${money(capital)} in today's holdings. Selecting current holdings biases this comparison with past results.`)}</p>
        {!monthly && <p>{t("현재 종목으로 과거를 비교한 모의 결과로, 실제 계좌 수익률과 다를 수 있어요.",
          "This simulation may differ from your actual account return.")}</p>}
        {trainedFrom && ["max","quiet","defense","sharpe"].includes(chosen) && <p>{t("실험 시작 전 60구간을 보고 221개 조합 중 하나를 골랐어요. 그래프는 그 뒤의 성과예요.",
          "The graph shows performance after selection from 221 candidates using 60 prior returns.")}</p>}
        <InfoDisclosure summary={t("투자 방법별 최종 성과","Final results by method")}>
          <p>{t("최대 낙폭은 고점에서 가장 많이 떨어졌을 때의 하락률이에요. 연 변동성은 가격이 흔들린 정도를 1년 단위로 나타낸 값이에요.",
            "Maximum drawdown is the largest decline from a prior peak. Volatility is annualized.")}</p>
          <table className={styles.results}><thead><tr>
            <th>{t("조합","Method")}</th><th>{t("수익률","Return")}</th>
            <th>{t("최대 낙폭","Drawdown")}</th><th>{t("연 변동성","Volatility")}</th>
          </tr></thead><tbody>{paths.map(p => <tr key={p.method} data-chosen={p.method===chosen}>
            <th>{p===base ? labels[p.method][0] : <Button type="button" variant="bare"
              aria-pressed={chosen===p.method} onClick={()=>select(p.method)}>{labels[p.method][0]}</Button>}
              <small>{money(p.values.at(-1)!)}</small>
            </th>
            <td>{pct(p.returns.at(-1)!,true)}</td><td>{pct(p.drawdown)}</td><td>{pct(p.volatility)}</td>
          </tr>)}</tbody></table>
        </InfoDisclosure>
        <InfoDisclosure summary={t("시작 비중","Starting weights")}>
          <table><thead><tr><th>{t("종목","Holding")}</th>{lines.map(p => <th key={p.method}>{labels[p.method][0]}</th>)}</tr></thead>
            <tbody>{assets.map((asset,i) => <tr key={i}><th>{asset.name} · {asset.ticker}</th>
              {lines.map(p => <td key={p.method}>{pct(p.weights[i])}</td>)}</tr>)}</tbody></table>
        </InfoDisclosure>
        {!monthly && primary.range && <InfoDisclosure summary={t("앞으로 약 3개월은 어떨까요?","What about the next three months?")}>
          <p>{t("비교 구간의 수익률을 5단계씩 다시 뽑아 두 조합에 같은 가상 시장 320개를 적용했어요. 각 조합의 10·50·90분위 수익률이에요.",
            "The same 320 simulated markets sampled in five-step blocks. Returns at the 10th, 50th and 90th percentiles.")}</p>
          <PairedRanges lines={[primary,base]} labels={labels}/>
        </InfoDisclosure>}
        <InfoDisclosure summary={t("계산 기준과 자료 제한","Method and data limits")}>
          <p>{t("원화 환산 조정 종가로 계산하며 소수점 거래를 가정해요. 수수료·세금·별도 배당금은 반영하지 않아요.",
            "Adjusted closes in KRW, assuming fractional trades. Fees, taxes and separate distributions are excluded.")}</p>
          {trainedFrom && <p>{dateLabel(trainedFrom)} – {dateLabel(dates[0])} · {t(
            "출발까지 60개 수익률로 후보 221개를 비교했어요. 상한은 40%와 동일 비중에 5%p를 더한 값 중 큰 값이며, 샤프 계산의 무위험수익률은 0%예요. 순위는 후보 안에서만 유효해요.",
            "Ranked 221 candidates on 60 prior returns. Cap per asset is the greater of 40% or equal weight plus 5 percentage points. Sharpe uses a zero risk-free rate. Rankings cover these candidates only.")}</p>}
          {monthly && <p>{t("추가 투자일","Deposit dates")} · {report.payments.map(dateLabel).join(", ")}</p>}
          {targetApproval&&<p>{targetStamp}<br/>{t("조회 당시 승인된 목표를 과거에 적용한 모의 결과예요.","The targets approved at lookup time were projected back in time.")}</p>}
          {unavailable.map(reason=><p key={reason}>{reason}</p>)}
          {!!report.carriedFxDates.length && <p>{t("이전 환율 적용일","Dates using carried FX")} · {report.carriedFxDates.map(dateLabel).join(", ")}</p>}
        </InfoDisclosure>
      </div>
    </div>
  </div>;
}

function PairedRanges({lines,labels}:{lines:WeightPath[];labels:ReturnType<typeof methods>}) {
  const all = lines.flatMap(line => line.range ?? []);
  const min = Math.min(...all), max = Math.max(...all);
  const position = (value:number) => max === min ? 50 : 1 + 98 * (value - min) / (max - min);
  return lines.map(({range,method},i) => range && <div className={styles.row} key={method}>
    <b>{labels[method][0]}</b><span>{range.map(v => pct(v,true)).join(" · ")}</span>
    <div className={styles.range} data-series={i} aria-hidden="true">
      <span style={{left:position(range[0])+"%",width:(position(range[2])-position(range[0]))+"%"}}/>
      <i style={{left:position(range[1])+"%"}}/>
    </div>
  </div>);
}

function Chart({lines,dates,at,setAt,labels}:{lines:WeightPath[];dates:string[];at:number;setAt:(n:number) => void;labels:ReturnType<typeof methods>}) {
  const {t} = useI18n();
  const values = lines.flatMap(line => line.returns);
  const low = Math.min(...values,0), high = Math.max(...values,0);
  const x = (i:number) => 100 * i / (dates.length - 1);
  const y = (n:number) => high === low ? 50 : 6 + 88 * (high - n) / (high - low);
  const extreme = Math.abs(low) > high ? low : high;
  return <div className={styles.chart}>
    <div className={styles.plot}>
      {[...new Set([0,extreme])].map(v => <span className={styles.level} key={v} style={{top:y(v)+"%"}}>
        <small>{v.toLocaleString("ko-KR",{style:"percent",maximumFractionDigits:1})}</small></span>)}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {lines.map((p,i) => <polyline key={p.method} data-series={i} fill="none" vectorEffect="non-scaling-stroke"
          points={p.returns.map((v,k) => x(k)+","+y(v)).join(" ")}/>)}
      </svg>
      <span className={styles.cursor} style={{left:x(at)+"%"}}/>
      {lines.map((p,i) => <i key={p.method} data-series={i} style={{left:x(at)+"%",top:y(p.returns[at])+"%"}}/>)}
      <Input presentation="bare" type="range" min={0} max={dates.length - 1} value={at}
        aria-label={t("비중 실험 비교 시점","Weight experiment comparison date")} aria-valuetext={dateLabel(dates[at]) + " · " + lines.map(p => labels[p.method][0]+" "+pct(p.returns[at],true)).join(" · ")}
        onChange={e => setAt(Number(e.target.value))}/>
    </div>
    <div><span>{dateLabel(dates[0])}</span><span>{dateLabel(dates.at(-1)!)}</span></div>
  </div>;
}
