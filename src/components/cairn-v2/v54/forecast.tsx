"use client";
import {useEffect,useState} from "react";
import {Button,Field,Input,Select} from "@/components/cairn-ui";
import {useI18n} from "@/components/i18n/locale-provider";
import {SIMULATION_BINDING_HEADER} from "@/lib/cairn-v2/home-simulation-read";
import type {SimulationRead} from "@/lib/cairn-v2/simulation-contract";
import type {BetaContext} from "@/lib/cairn-v2/navigation";
import {previewOnly,scorePath,summarizePersonalRuns,type Report,type Run} from "@/lib/forecast/personal-paths";
import css from "./forecast.module.css";

export type VerificationProps={read:SimulationRead;name?:string;change:(context:BetaContext)=>void};
const day=(s:string)=>s.replaceAll("-",".");
const pct=(n:number)=>(n>1?"+":"")+((n-1)*100).toFixed(2)+"%";
const won=(n:number)=>Math.round(n).toLocaleString("ko-KR")+"원";
const pp=(n:number)=>n.toFixed(2)+"%p";

function Picker({name,labels,value,change}:{name:string;labels:string[];value:number;change?:(i:number)=>void}){
  return <Field presentation="bare" className="cv-select"><span>{name}</span>
    {change&&<Select presentation="bare" aria-label={name} value={value} onChange={e=>change(Number(e.target.value))}>
      {labels.map((s,i)=><option key={s} value={i}>{s}</option>)}</Select>}
    <b>{labels[value]??"—"}{change&&<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden><path d="m2 4 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.4"/></svg>}</b>
  </Field>;
}

function Plot({run,money,setMoney,adjust,setAdjust}:{run:Run;money:boolean;setMoney:(b:boolean)=>void;adjust:boolean;setAdjust:(b:boolean)=>void}){
  const {t}=useI18n();
  const [at,setAt]=useState(run.horizon as number);
  const {horizon,capital,model:{bands},frozen,adjusted}=run;
  const comparable=!previewOnly(run)&&!run.coverage?.goldExcludedKrw;
  const path=adjust&&comparable?adjusted:null;
  const format=(v:number)=>money?won(v*capital):pct(v);
  const focus=frozen?.[at]??bands[at].mid, {mid,lo,hi}=bands[at];
  const stamp=run.dates[at]?day(run.dates[at]):at?t(at+"일 뒤","Day "+at):t("시작일","Start");
  const simulated=!!run.adjustedReplay;
  const label=stamp+" · "+(!frozen?t("예측 중앙값","Forecast median"):
    simulated?t("수정주가 모의 결과","Adjusted-price replay"):t("그대로 보유한 결과","Unchanged holdings"));
  const display=(v:number)=>money?Math.round(v*capital):Number(((v-1)*100).toFixed(2));
  const delta=display(focus)-display(mid);
  const difference=money?won(Math.abs(delta)):pp(Math.abs(delta));
  const verdict=!frozen||!at?t("예측 범위","Forecast range"):focus<lo?t("예측 범위보다 낮아요","Below range"):focus>hi?t("예측 범위보다 높아요","Above range"):t("예측 범위 안에 있어요","Inside range");
  const top=Math.max(...bands.map(b=>b.hi),...frozen??[],...path??[]);
  const bottom=Math.min(...bands.map(b=>b.lo),...frozen??[],...path??[]);
  const wide=typeof window!=="undefined"&&matchMedia("(min-width: 900px)").matches;
  const width=wide?680:352,height=wide?275:213;
  const x=(i:number)=>7+i*(width-14)/horizon;
  const y=(v:number)=>14+(top-v)*(height-28)/Math.max(.002,top-bottom);
  const line=(values:number[])=>values.map((v,i)=>x(i).toFixed(2)+","+y(v).toFixed(2));
  const low=line(bands.map(p=>p.lo)),high=line(bands.map(p=>p.hi));
  const draw=(points:string[],name:string)=><polyline vectorEffect="non-scaling-stroke" points={points.join(" ")} fill="none" className={name} strokeLinecap="round" strokeLinejoin="round"/>;
  const dot=(n:number,id:string)=><i data-dot={id} style={{top:100*y(n)/height+"%"}}/>;
  return <>
    <div className="cv-title"><span>{label}</span>
      <Button variant="bare" type="button" aria-label={money?t("수익률로 전환","Show return"):t("평가액으로 전환","Show value")} onClick={()=>setMoney(!money)}><b data-long={format(focus).length>13}>{format(focus)}</b></Button>
      <div>{!at?t("시작일 기준","At origin"):frozen?<>
        {delta?t("예측 중앙값 "+format(mid)+"보다 ","Versus "+format(mid)+" "):t("예측 중앙값과 ","Median ")}
        <strong>{!delta?t("같아요.","matched"):difference+(delta>0?t(" 높아요."," above"):t(" 낮아요."," below"))}</strong>
      </>:<>{t("이후 시세가 없어 ","Awaiting prices · ")}<strong>{t("결과를 기다리고 있어요.","Pending")}</strong></>}</div>
    </div>
    <div className="cv-plot"><svg viewBox={"0 0 "+width+" "+height} preserveAspectRatio="none" aria-hidden>
      <path vectorEffect="non-scaling-stroke" stroke="var(--line)" strokeDasharray="3 4" d={"M7 "+y(1)+"H"+(width-7)}/>
      <polygon points={[...low,...high.slice().reverse()].join(" ")} fill="var(--down)" fillOpacity=".12"/>
      {draw(low,"cv-edge")}{draw(high,"cv-edge")}{draw(line(bands.map(p=>p.mid)),"cv-mid")}
      {frozen&&draw(line(frozen),"cv-fixed")}{path&&draw(line(path),"cv-adjusted")}
    </svg>
    <div className="cv-trace" style={{left:100*x(at)/width+"%"}}>{dot(mid,"mid")}{frozen&&dot(focus,"frozen")}{path&&dot(path[at],"adjusted")}</div>
    <Input presentation="bare" type="range" aria-label={t("예측 비교 시점","Forecast comparison step")} aria-valuetext={label+" "+format(focus)+" · "+verdict}
      min={0} max={horizon} value={at} step={1} onChange={e=>setAt(Number(e.target.value))}/>
    </div>
    <div className="cv-axis"><span>{day(run.origin)}</span><span>{at} / {horizon}{t("일","d")}</span>
      <span>{frozen?day(run.dates[horizon]):t(horizon+"일 뒤","Day "+horizon)}</span></div>
    <div className="cv-legend">{frozen&&<span><i/>{simulated?t("모의 결과","Replay"):t("보유 결과","Held")}</span>}
      <span><i className="cv-legend-mid"/>{t("예측 중앙값","Median")}</span><span><i className="cv-legend-band"/>{t("예측 범위","Range")}</span>
      {path&&<span><i className="cv-legend-adj"/>{t("매매 반영","Adjusted")}</span>}</div>
    <div className="cv-values"><div><b>{verdict}</b><small>{t("예측 300개 중 가운데 80%","Middle 80% of 300 paths")}</small></div>
      <div>{format(lo)} ~ {format(hi)}</div></div>
    <div className="cv-filter">{comparable&&!run.issued&&frozen&&<Button type="button" variant="bare" data-action="adjust" aria-pressed={adjust}
      onClick={()=>setAdjust(!adjust)}>{t("중간에 매매한 경우도 보기","Show trading effects")}</Button>}
      <div className="cv-tools">{[false,true].map(v=><Button key={String(v)} type="button" variant="bare" aria-pressed={money===v}
        onClick={()=>setMoney(v)}>{v?t("평가액","Value"):t("수익률","Return")}</Button>)}</div>
    </div>
    {comparable&&adjust&&frozen&&!run.issued&&<div className="cv-row"><span>{t("매매 반영 · 입출금 효과 제외","Adjusted for flows")}</span>
      <b data-v="adjusted">{path?format(path[at]):t("연결 수익률 부족","Incomplete history")}</b></div>}
  </>;
}

function Scores({runs,run}:{runs:Run[];run:Run}){
  const {t}=useI18n();
  const scores=summarizePersonalRuns(runs);
  if(!scores)return null;
  const [a,b]=scores,gap=b.error-a.error;
  function row(label:string,fmt:(s:typeof a)=>string){return <tr><th scope="row">{label}</th><td>{fmt(a)}</td><td>{fmt(b)}</td></tr>;}
  return <section className="cv-data"><h3>{t("다른 시기에도 맞았을까요?","How often was it close?")}</h3>
    {runs.some(r=>r.coverage?.goldExcludedKrw)&&<p>{t("각 시작일의 상장 종목 기준이에요. 금현물은 제외했어요.","Listed holdings at each origin. Physical gold excluded.")}</p>}
    {a.count<runs.length&&<p>{t("금리·평가 근거가 확인된 구간만 집계했어요.","Only windows with verified rates and valuations are scored.")}</p>}
    <p>{t("시작일을 바꿔 비교한 "+a.count+"번 중 ","In "+a.count+" windows, ")}<strong>{a.hits}{t("번","")}</strong>{t("은 마지막 수익률이 예측 범위 안에 있었어요."," ended inside the interval.")}</p>
    <table><thead><tr><th>{t("비교 기준","Metric")}</th><th>{t("금리 반영","Rates")}</th><th>{t("금리 미반영","Baseline")}</th></tr></thead><tbody>
      {row(t("평균 예측 오차","Mean error"),s=>pp(s.error))}
      {row(t("범위 안에 든 횟수","In range"),s=>s.hits+" / "+s.count+t("회",""))}
      {row(t("평균 범위 폭","Mean width"),s=>pp(s.width))}
      {row(t("최대 낙폭 오차","Drawdown error"),s=>pp(s.drawdown))}
    </tbody></table>
    <p>{t("금리를 반영했을 때 평균 예측 오차가 ","Mean absolute error with rates was ")}<strong>
      {Math.abs(gap)<.005?t("거의 같았어요.","similar."):pp(Math.abs(gap))+(gap>0?t(" 더 작았어요."," lower."):t(" 더 컸어요."," higher."))}</strong>
      {t(" 범위가 넓으면 그 안에 들기도 쉬워요."," Wider intervals are easier to hit.")}</p>
    <details><summary>{t("시작일별 예측과 결과","By origin")}</summary><table><thead><tr><th>{t("시작일","Start")}</th><th>{t("예측 중앙값","Median")}</th><th>{t("보유 결과","Held")}</th></tr></thead>
      <tbody>{runs.filter(r=>r.rate!==null&&!previewOnly(r)).map(r=><tr key={r.id} className={r.id===run.id?"cv-chosen":undefined}><th>{day(r.origin)}</th>
        <td>{pct(r.model.bands.at(-1)!.mid)}</td><td>{pct(r.frozen!.at(-1)!)}</td></tr>)}</tbody></table></details>
  </section>;
}

function Details({run}:{run:Run}){
  const {t}=useI18n();
  return <section className="cv-data cv-details">
    <details><summary>{t("시작일의 종목과 비중","Original holdings")}</summary>
      {!!run.coverage?.missingHistory?.length&&<>
        <p>{t("가격·환율 이력 또는 출처 미확인","Unverified price, FX history or source")} · {run.coverage.missingHistory.join(", ")}</p>
        <p>{t("비교 종목만으로 시작 비중을 다시 계산하고 이후 수정주가와 환율 변화를 적용했어요. 실제 계좌 수익률과 다를 수 있어요.","Opening weights cover the selected holdings only. Adjusted price and FX changes may differ from actual account returns.")}</p>
      </>}
      <div className="cv-row"><span>{t("시작 평가액","Opening value")}</span><b>{won(run.capital)}</b></div>
      <div className="cv-row"><span>{t("미국 정책금리","US target midpoint")}</span><b>{run.rate===null?"—":run.rate.toFixed(2)+"%"}</b></div>
      {run.assets.map((asset,i)=><div className="cv-row" key={i}><span>{asset.ticker}</span><b>{(100*asset.weight).toFixed(2)}%</b></div>)}
    </details>
    <details><summary>{t("예측은 어떻게 계산하나요?","Calculation")}</summary>
      {run.adjustedReplay&&!run.coverage?.missingHistory?.length&&<p>{t("수정주가의 조정 비율이 달라져, 같은 수량을 보유한 결과 대신 시작 비중에 수정주가와 환율 변화를 적용했어요.","Adjustment factors changed. The replay uses adjusted prices and FX at opening weights.")}</p>}
      <p>{t("출발일의 원화 평가 비중으로 같은 날의 종목별 수익률을 함께 뽑아요. 가격은 수정주가, 환율은 해당 평가일 기준이에요.","Opening KRW weights and joint adjusted returns with dated FX.")}</p>
      <p>{run.rate===null?t("금리 이력이 부족해 모든 날을 같은 확률로 뽑았어요. 띠는 각 시점의 가운데 80%예요.","Rates were unavailable. Days are drawn uniformly. Bands cover the middle 80% at each step."):
        t("출발일과 미국 정책금리가 비슷했던 날을 더 자주 뽑아요. 기본 모형은 모든 날의 확률이 같아요. 띠는 각 시점의 가운데 80%예요.","The policy model favors similar US rates. The baseline draws uniformly. Bands cover the middle 80% at each step.")}</p>
      {!run.issued&&run.frozen&&<p>{t("지금 다시 계산한 과거 재현이에요. 수정된 시세와 금리 자료가 포함될 수 있어요.","Retrospective replay can use revised data.")}</p>}
      {run.adjusted&&<p>{t("매매 반영 선은 일별 수익률을 이어 출발일 평가액에 적용해요.","The trading overlay compounds linked daily returns.")}</p>}
    </details>
    {run.frozen&&run.rate!==null&&!previewOnly(run)&&<details><summary>{t("오차와 낙폭은 어떻게 읽나요?","Error and drawdown")}</summary><p>{t("보유 유지 결과와 예측 중앙값의 차이를 비교해요. 최대 낙폭은 이전 고점에서 가장 크게 떨어진 비율이에요.","We compare frozen holdings with the median. Drawdown measures the largest peak-to-trough decline.")}</p></details>}
  </section>;
}
const horizons=[63,126,252],lookbacks=[90,252,504];
export function Verification({read}:VerificationProps){
  const {t}=useI18n();
  const [future,setFuture]=useState(false),[look,setLook]=useState(1),[length,setLength]=useState(0);
  const [i,select]=useState(0),[money,setMoney]=useState(false),[adjust,setAdjust]=useState(false);
  const [saved,open]=useState(""),[retry,reload]=useState(0);
  const [saving,setSaving]=useState(""),[feedback,notify]=useState("");
  const [checking,check]=useState("");
  const binding=read.displayBinding,scope=read.context.scope;
  const url="/beta/api/personal-forecast?"+new URLSearchParams({scope,lookback:String(lookbacks[look]),horizon:String(horizons[length]),mode:future?"future":"past"});
  const key=JSON.stringify([url,saved,retry,binding,read.readReceipt]);
  const [loaded,receive]=useState<{key:string;report:Report|null;sessionChanged?:boolean}>();
  useEffect(()=>{
    if(!binding)return;
    const controller=new AbortController();
    const headers=new Headers({[SIMULATION_BINDING_HEADER]:binding});
    if(saved)headers.set("X-Cairn-Forecast",saved);
    void fetch(url,{headers,signal:controller.signal,cache:"no-store",credentials:"same-origin"})
      .then(async r=>{
        const changed=r.status===409&&(await r.json()).error==="session_changed";
        const report=r.ok&&r.headers.get(SIMULATION_BINDING_HEADER)===binding?await r.json():null;
        if(!controller.signal.aborted)receive({key,report,sessionChanged:changed});
      }).catch(()=>{if(!controller.signal.aborted)receive({key,report:null});});
    return ()=>controller.abort();
  },[binding,key,saved,url]);
  const report=loaded?.key===key?loaded.report:undefined;
  const refreshAccount=!binding||(loaded?.key===key&&loaded.sessionChanged);
  const runs=report?.runs??[],run=runs[i]??runs[0];
  const dates=runs.map(r=>day(r.origin));
  const already=run&&(report?.receipt===run.id||report?.saved.some(r=>r.id===run.id));
  function reset(){select(0);open("");notify("");check("");}
  async function save(){
    if(!run||!binding||saving)return;
    setSaving(key);
    check("");notify("");
    let conflict=false;
    try{
      const res=await fetch(url,{method:"POST",cache:"no-store",credentials:"same-origin",
        headers:{[SIMULATION_BINDING_HEADER]:binding,"X-Cairn-Forecast":run.id}});
      conflict=res.status===409;
      if(!res.ok||res.headers.get(SIMULATION_BINDING_HEADER)!==binding)throw Error("changed");
      const result:Report=await res.json();
      if(result.receipt!==run.id)throw Error("changed");
      receive({key,report:result});
      notify(t("예측 보관함에 저장했어요.","Saved."));
    }catch{
      check(run.id);
      notify(conflict?t("저장 조건이 바뀌었어요. 최신 예측을 확인해 주세요.","Conditions changed. Review the updated forecast."):
        t("저장 여부를 확인하지 못했어요. 보관함을 다시 확인해 주세요.","Save unconfirmed. Check the archive again."));
      reload(n=>n+1);
    }
    finally{setSaving("");}
  }
  const captions={preview:t("미리보기만 가능해요. 저장하거나 채점하지 않아요.","Preview only. Saving and scoring are unavailable."),
    anchor:t("출발일에 검증된 보유 구성과 평가액이 필요해요.","Missing verified holdings at origin."),
    market:t("선택한 과거 구간의 가격·환율이 부족해요.","Incomplete training prices or FX."),
    outcome:t("이후 가격·환율이나 수량 유지 근거가 부족해요.","Cannot verify later prices, FX or unchanged quantities."),
    calendar:t("거래일 자료가 부족해요.","Calendar unavailable."),rates:t("금리 이력 부족","Rates unavailable"),disabled:t("현재 이용할 수 없어요.","Unavailable.")};
  return <div className={css.root}>
    <div className="cv-tabs"><div>{[false,true].map(v=><Button key={String(v)} type="button" variant="bare" aria-pressed={v===future}
      disabled={!!saving} onClick={()=>{if(v!==future){reset();setFuture(v);}}}>{v?t("새 예측","New forecast"):t("과거와 비교","Past comparison")}</Button>)}</div>
      <small>{future?run?.issued?t("저장 원본","Original"):t("새 예측","New"):t("과거 재현","Replay")} · {t("거래일 기준","Sessions")}</small></div>
    <div className="cv-layout"><div className="cv-primary">
      <p className="cv-intro">{!run&&!future?t("시작일과 기간을 기준으로 과거 예측을 재현해요.","Replay forecasts for the selected origin and period."):
        run?.rate===null?t("금리 이력이 부족해 금리 미반영 모형으로 계산했어요.","Insufficient rate history. Uniform model shown."):
        future?<>{t("과거 "+lookbacks[look]+"일 중 정책금리가 비슷했던 날을 더 많이 반영해 ","From "+lookbacks[look]+" sessions with similar rates, ")}
          <b>{t("이후 "+horizons[length]+"일","next "+horizons[length]+" sessions")}</b>{t("을 예측해요."," forecast.")}</>:
        run?.coverage?.missingHistory?.length?t("당시 학습 자료가 충분한 종목으로 금리 반영 예측과 수정주가 모의 결과를 비교해요.","Compare the policy forecast with an adjusted-price replay for holdings with enough training history."):
        run?.adjustedReplay?t("금리 반영 예측과 당시 종목의 수정주가 모의 결과를 비교해요.","Compare the policy forecast with an adjusted-price replay of the original holdings."):
        <>{t("정책금리를 반영한 ","Compare the policy ")}<b>{t("예측","forecast")}</b>{t("과 당시 종목을 "," with ")}<b>{t("그대로 보유한 결과","unchanged holdings")}</b>{t("를 비교해요."," .")}</>}</p>
      <div className="cv-controls">
        <Picker name={t("시작일","Origin")} labels={dates} value={i} change={future?undefined:select}/>
        <Picker name={t("참고한 과거","Lookback")} labels={lookbacks.map(n=>n+t("일","d"))} value={look} change={saving?undefined:n=>{reset();setLook(n);}}/>
        <Picker name={t("예측 기간","Horizon")} labels={horizons.map(n=>n+t("일","d")+(n===252?t(" (실험)"," (trial)"):""))} value={length} change={saving?undefined:n=>{reset();setLength(n);}}/>
      </div>
      {run?.coverage&&<div className="cv-note">
        {(run.coverage.goldExcludedKrw>0||!!run.coverage.missingHistory?.length)&&<div>
          {t(run.assets.length+"종목 비교 · 저장 평가액의 ",run.assets.length+" holdings · share of stored value ")}{(run.coverage.includedRatio*100).toFixed(2)}%
          {run.coverage.goldExcludedKrw>0&&<> · {t("금현물 제외 ","Physical gold excluded ")}{won(run.coverage.goldExcludedKrw)}</>}
        </div>}
        {run.coverage.estimated&&<div>{t("출발일 기록에 추정치가 있어요.","The opening record includes estimates.")}</div>}
        {!!run.coverage.exclusions.length&&<div>{t("비교 제외","Excluded from comparison")} · {run.coverage.exclusions.join(", ")}</div>}
        {run.repriced&&<div>{t("저장 평가와 달라 당시 수량에 종가와 환율을 다시 적용했어요.","Stored marks differed. Recorded quantities repriced at closing prices and FX.")}</div>}
        {(previewOnly(run)||run.rate===null)&&<div>{future?captions.preview:t("모의 비교 · 채점 제외","Unscored replay")}</div>}
        {!!report?.skippedWindows&&<div>{t("자료를 검증할 수 없는 "+report.skippedWindows+"개 구간 제외",report.skippedWindows+" unverified windows omitted")}</div>}
      </div>}
      {run?<><Plot key={run.id} {...{run,money,setMoney,adjust,setAdjust}}/>{run.carried&&<small>{t("일부 최근 확인 환율 적용","Includes carried FX")}</small>}</>:
        <section className="cv-data" role="status"><p>{refreshAccount?t("계좌를 다시 확인해 주세요.","Refresh account."):report===undefined?t("계산 중…","Calculating…"):report?.issue?captions[report.issue]:t("조회하지 못했어요.","Read failed.")}</p>
          {!!report?.skippedWindows&&<small>{t("자료를 검증할 수 없는 "+report.skippedWindows+"개 구간 제외",report.skippedWindows+" unverified windows omitted")}</small>}
          {refreshAccount?<Button type="button" variant="bare" onClick={()=>window.location.reload()}>{t("화면 새로고침","Reload page")}</Button>:
            report!==undefined&&<Button type="button" variant="bare" onClick={()=>reload(n=>n+1)}>{t("다시 확인","Retry")}</Button>}</section>}
    </div>
    <aside>{future&&report?<section className="cv-data">
      <h3>{t("예측 보관함","Forecast archive")}<small>{t("이 계좌 범위","Selected scope")}</small></h3>
      {!report.archive?<p>{t("저장소에 연결할 수 없어요.","Archive unavailable.")}</p>:
        run&&report.issue!=="preview"&&report.issue!=="rates"&&<p>{report.issue?captions[report.issue]:run.eligible===false?t("거래 시작 후 저장한 예측은 사전 채점에서 제외해요.","Late saves are not scored."):
        t("선택한 조건과 예측 범위를 저장해 다시 볼 수 있어요.","Save the forecast and reopen it later.")}</p>}
      {run?.eligible&&run.issued&&run.frozen&&<p>{t("사전 예측 오차","Forecast error")} {pp(scorePath(run.model,run.frozen).error)}</p>}
      {run&&<Button type="button" variant="bare" className="cv-save" disabled={!report.archive||!!report.issue||!!saving||already||!!run.issued} onClick={save}>
        {already||run.issued?t("이미 저장한 예측이에요","Already saved"):saving?t("저장 중…","Saving…"):t("이 예측 저장하기","Save forecast")}</Button>}
      <div role="status" className="cv-note">{checking&&report.saved.some(r=>r.id===checking)
        ?t("보관함에서 저장한 예측을 확인했어요.","Confirmed in the archive."):feedback}</div>
      {(checking||!report.archive)&&<Button type="button" variant="bare" disabled={!!saving} onClick={()=>reload(n=>n+1)}>{t("보관함 다시 확인","Refresh archive")}</Button>}
      {report.saved.map(r=><div className="cv-tail" key={r.id}><span>{day(r.origin)} · {r.lookback}{t("일","d")} → {r.horizon}{t("일","d")}
        <small>{t("예측 중앙값 ","Median ")}{pct(r.median)} {run?.id===r.id&&!run.frozen&&t("· 결과 대기","· Pending")}</small></span>
        <Button variant="bare" type="button" disabled={!!saving} onClick={()=>{reset();setLook(lookbacks.indexOf(r.lookback));setLength(horizons.indexOf(r.horizon));open(r.id);}}>
          {saved===r.id?t("선택됨","Selected"):t("열기","Open")}</Button></div>)}
    </section>:run&&<Scores {...{run,runs}}/>}
    {run&&<Details run={run}/>}</aside></div>
  </div>;
}
