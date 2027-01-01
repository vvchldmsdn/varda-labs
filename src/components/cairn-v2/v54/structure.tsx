"use client";

import { useCallback, useMemo, useState, type ComponentProps } from "react";
import { Button, Select } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { instrumentLabel } from "@/lib/instrument-display";
import type { DomainRead, ReadState } from "@/lib/cairn-v2/read-contract";
import { constellation, strongest } from "@/lib/cairn-v2/structure-layout";
import { layoutPortfolioTreemap } from "@/lib/portfolio-structure-treemap";
import { useBetaPreferences } from "../beta-provider";
import { ringShapes } from "../v38-mobile-allocation";
import { useRiskRead, type RiskSessionProblem } from "../v42/risk-read";
import type { HoldingSummary } from "../v16-holding-read";
import css from "./structure.module.css";

type Query = ReturnType<typeof useRiskRead>;
export type StructureProps = {
  rows: HoldingSummary[]; state: ReadState; read?: DomainRead; query?: Query;
  onBlocked: (reason: RiskSessionProblem) => void;
};
const colors = ["#648db4","#b0849e","#c69460","#559b8c","#8990bf","#c37662","#8b9d6a","#698b9a"];
const pct = (v: number | null) => v == null ? "—" : v.toFixed(1) + "%";
const signed = (v: number, digits = 2) => (v > 0 ? "+" : "") + v.toFixed(digits);

function Choice({choices, ...props}: ComponentProps<typeof Select> & {choices: Record<string,string>}) {
  return <span className="toolPicker54">
    <span aria-hidden>{choices[String(props.value)]}</span>
    <Select presentation="bare" {...props}>
      {Object.entries(choices).map(([key,name])=><option key={key} value={key}>{name}</option>)}
    </Select>
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden fill="none">
      <path d="m2 4 4 4 4-4" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round"/>
    </svg>
  </span>;
}

type Node = ReturnType<typeof constellation>[number];
// Prefer a straight connection. Bend it slightly if another node would obscure the line.
function edgePath(a: Node, b: Node, nodes: Node[], width: number, height: number) {
  const dx=b.x-a.x, dy=b.y-a.y, distance=Math.hypot(dx,dy)||1;
  let best=Infinity, path="";
  for (const offset of [0,32,-32,60,-60,96,-96,140,-140]) {
    const cx=(a.x+b.x)/2-offset*dy/distance, cy=(a.y+b.y)/2+offset*dx/distance;
    let cost=.09*Math.abs(offset);
    for (let k=1;k<18;k++) {
      const t=k/18, q=1-t;
      const x=q*q*a.x+2*q*t*cx+t*t*b.x, y=q*q*a.y+2*q*t*cy+t*t*b.y;
      if (x<3 || x>width-3 || y<3 || y>height-3) cost+=75;
      for (const node of nodes) {
        if (node!==a && node!==b) cost+=Math.max(0,node.rad+5-Math.hypot(node.x-x,node.y-y));
      }
    }
    if (cost<best) {
      best=cost;
      path=`M${a.x} ${a.y} Q${cx} ${cy} ${b.x} ${b.y}`;
    }
    if (!cost) break;
  }
  return path;
}

const textSize = (label: string, space: number, max=14) =>
  Math.min(max, space / Math.max(1, Array.from(label).reduce((n,c)=>n+(c.charCodeAt(0)>255 ? 1 : .66),0)));

export function Structure(props: StructureProps) {
  // The matrix already owns the active request on mobile. Desktop loads on open only.
  const desktop = useRiskRead(props.query ? undefined : props.read, 90, props.onBlocked);
  const query = props.query ?? desktop;
  const { t } = useI18n();
  const { selected, setSelected } = useBetaPreferences();
  const [mode, setMode] = useState<"ring"|"map"|"network">("network");
  const [group, setGroup] = useState("asset");
  const [order, setOrder] = useState("relation");
  const [width,setWidth] = useState(344);
  const measure = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width >= 756 ? 480 : 344));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const risk = query.data?.risk;
  const complete = risk && risk.provenance.usableReturnObservations === query.period;
  const items = useMemo(() => props.rows.flatMap(row =>
    row.weight != null && row.weight > 0 && Number.isFinite(row.weight) ? [{...row, weight: row.weight}] : []
  ).sort((a,b) => b.weight-a.weight), [props.rows]);
  const graph = useMemo(() => {
    const instruments = risk?.calculation.instruments ?? [];
    const indices = items.map(r => !r.ticker ? -1 : instruments.findIndex(i =>
      i.market === r.market && i.currency === r.nativeCurrency && i.ticker === r.ticker.trim().toUpperCase()));
    const matrix = complete ? risk.calculation.portfolio?.correlationMatrix : null;
    const value = (a: number,b: number) => {
      const x = indices[a], y = indices[b];
      const v = x === y || x < 0 || y < 0 ? null : matrix?.[x]?.[y];
      return v != null && Number.isFinite(v) && Math.abs(v) <= 1 ? v : null;
    };
    const visible = items.slice(0, 24);
    const pairs = visible.map((_,i) => visible.map((_,j) => value(i,j)));
    const height = Math.max(306, visible.length * 24);
    return { value, visible, height, nodes: constellation(visible, pairs, width, height) };
  }, [items, risk, complete, width]);
  const active = Math.max(0, items.findIndex(row => row.key === selected));
  const item = items[active];
  if (!item) return <p role="status">{t("비중을 확인할 수 있는 종목이 없어요.", "No verified allocation weights.")}</p>;
  const net = mode === "network";
  const point = graph.nodes[active];
  const links = strongest(graph.visible.map((_,i) => graph.value(active,i)),active);
  const choose = (i: number) => setSelected(items[i].key);
  const category = (row: typeof item) => {
    if(group === "account") return row.account || t("미확인","Unknown");
    if(group === "currency") return row.nativeCurrency || t("미확인","Unknown");
    if(row.gold || row.assetClass === "commodity") return t("원자재","Commodities");
    if(row.assetClass === "stock") return t("주식","Stock");
    if(row.assetClass === "etf") return "ETF";
    return row.assetClass || t("기타","Other");
  };
  const groups = [...new Set(items.map(category))];
  const color = (i: number) => colors[groups.indexOf(category(items[i])) % colors.length];
  const label = (i: number) => [items[i].name,items[i].account,pct(items[i].weight)].filter(Boolean).join(" · ");
  const controls = (i: number) => ({
    role: "button", tabIndex: 0, "aria-pressed": active === i, "aria-label": label(i),
    onClick: () => choose(i), onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === " " || e.key === "Enter") {e.preventDefault(); choose(i);}
    }
  });
  const list = items.map((row,i) => ({row, i, r:graph.value(active,i)}));
  if (order === "relation" && net) list.sort((a,b) => a.i === active ? -1 : b.i === active ? 1 :
    (b.r == null ? -1 : Math.abs(b.r)) - (a.r == null ? -1 : Math.abs(a.r)));
  const status = !query.enabled ? t("실제 계좌의 조회가 필요해요.","Load your account first.") :
    query.failed ? t("분석 조회 실패","Unable to read correlations") :
    !risk ? t("공통 수익률 조회 중…","Loading aligned returns…") :
    !complete || !risk.calculation.portfolio?.correlationMatrix ?
      t("공통 수익률 부족 · 비중만 표시","Incomplete returns · weights only") : null;
  const name = (row: typeof item) => instrumentLabel(row);
  const displayName = (row: typeof item) => items.some(r=>r.key!==row.key && name(r)===name(row)) && row.account
    ? name(row)+" · "+row.account : name(row);
  const best = list.reduce<typeof list[number] | null>((top, next) =>
    next.r!=null && (top==null || Math.abs(next.r)>Math.abs(top.r!)) ? next : top, null);
  const network = <svg viewBox={`0 0 ${width} ${graph.height}`} className={css.graph} role="group" aria-label={t("별자리 그래프","Relations chart")}>
    {point && links.map(({index,value}) => <path key={index}
      d={edgePath(point,graph.nodes[index],graph.nodes,width,graph.height)} fill="none"
      stroke={value>0?"var(--mobile-up)":"var(--mobile-down)"} opacity=".7"
      strokeDasharray={value<0?"4 5":undefined} strokeWidth={.82+Math.abs(value)*1.5}/>)}
    {graph.nodes.map(({x,y,i,rad,pad}) => {
      const linked = links.some(link=>link.index===i), chosen = i===active;
      const text = name(items[i]), size = textSize(text,Math.max(43,rad*1.8));
      return <g key={items[i].key} {...controls(i)} transform={`translate(${x} ${y})`}>
        <circle r={pad} fill="transparent"/>
        <circle r={rad+(chosen?4:0)} fill="var(--tool-paper)"/>
        {chosen && <circle r={rad+4} stroke={color(i)} strokeWidth={1.5} fill="none"/>}
        <circle r={rad} stroke={color(i)} strokeOpacity={chosen?1:.56} fill={color(i)} fillOpacity={chosen ? .5 : linked ? .34 : .2}/>
        {size>=10 && <text fontSize={size} fontWeight={chosen?650:520}>{text}</text>}
      </g>;
    })}
  </svg>;
  const buckets = groups.map(name => {
    const entries = items.map((r,i) => ({key:String(i),value:r.weight})).filter(x=>category(items[+x.key])===name);
    return {key:name,value:entries.reduce((n,r)=>n+r.value,0),entries};
  });
  const gap = props.state === "ready" && item.target != null ? item.weight - item.target : null;
  const groupLabels: Record<string,string> = {asset:t("자산군","Class"),account:t("계좌","Account"),currency:t("거래 통화","Currency")};
  const periods = new Set([21,90,252]);
  if (query.period != null) periods.add(query.period);
  const periodLabels = Object.fromEntries([...periods].map(n=>[n,n+t("구간"," steps")]));
  if (query.period == null) periodLabels[""] = t("구간","Period");
  const sub = net ? status ?? t("원의 면적은 비중이에요. 가까울수록 비슷하게 움직여요.","Area shows weight. Nearby assets tend to move together.")
    : mode==="ring" ? t("조각을 선택하면 해당 종목의 비중을 확인할 수 있어요.","Select a slice to see its weight.")
    : t(`면적은 비중, 색은 ${groupLabels[group]} 구분이에요.`,`Area shows weight, color shows ${groupLabels[group].toLowerCase()}.`);
  return <div ref={measure} className={css.root}>
    <div className={css.bar}>
      <div className={css.tabs} role="group" aria-label={t("그래프 선택","Chart type")}>
        {(["ring","map","network"] as const).map((key,i) =>
          <Button type="button" variant="bare" key={key} aria-pressed={mode===key} onClick={()=>setMode(key)}>
            {[t("도넛","Donut"),t("비중 지도","Map"),t("별자리","Relations")][i]}
          </Button>)}
      </div>
      <div className={css.controls}>
        <Choice aria-label={t("분류","Grouping")} value={group} choices={groupLabels} onChange={e=>setGroup(e.target.value)}/>
        {net && <Choice aria-label={t("수익률 계산 구간","Return observations")} value={query.period ?? ""}
          disabled={!query.enabled} choices={periodLabels} onChange={e=>{if(e.target.value)query.select(Number(e.target.value),true);}}/>}
      </div>
    </div>
    {props.state!=="ready" && <small>{t("확인된 소계 기준","Verified subtotal")}</small>}
    <div className={css.split}>
      <div>
        <p className={css.sub} role="status">{sub}
          {net && query.failed && query.enabled && query.period!=null &&
            <Button variant="bare" type="button" onClick={()=>query.select(query.period!,true)}>{t("다시 확인","Retry")}</Button>}
        </p>
        {net ? network : mode==="ring" ? <svg viewBox="0 0 160 160" className={`${css.graph} ${css.ring}`} role="group" aria-label={t("도넛 그래프","Donut chart")}>
          {ringShapes(items).map((part,i)=><path key={part.key} d={part.d} {...controls(i)} fill={color(i)} opacity={i===active ? 1 : .52+.14*(i%3)}/>)}
          <text x={80} y={67} fontSize={textSize(name(item),72,8.5)}>{name(item)}</text>
          <text x={80} y={83} fontSize={14} fontWeight={570}>{pct(item.weight)}</text>
          <text x={80} y={97} fontSize={textSize(item.amount,72,7)}>{item.amount}</text>
        </svg> : <div className={css.map}>{layoutPortfolioTreemap(buckets,100,100).flatMap(box=>
          layoutPortfolioTreemap(buckets.find(b=>b.key===box.key)!.entries,box.width,box.height).map(cell=>{
            const i = Number(cell.key);
            return <Button variant="bare" key={i} type="button" aria-label={label(i)} aria-pressed={active===i} onClick={()=>choose(i)}
              style={{left:box.x+cell.x+"%",top:box.y+cell.y+"%",width:cell.width+"%",height:cell.height+"%",
                color:color(i),background:`color-mix(in srgb,${color(i)} ${i===active?54:18+7*(i%3)}%,var(--tool-paper))`}}>
              {cell.width>16&&cell.height>14&&<span>{name(items[i])}{cell.height>24&&<small>{pct(items[i].weight)}</small>}</span>}
            </Button>;
          }))}</div>}
        {net && items.length>24 && <small>{t("그림은 상위 24종목 · 전체는 아래 목록","Top 24 shown · see full list below")}</small>}
        {net && <div className={css.direction}><span>{t("같은 방향","Together")}</span>
          <span>{t("반대 방향","Opposite")}</span><span>{t("원화 수익률","KRW returns")}</span></div>}
        <div className={css.keys}>{buckets.map(b=><span key={b.key}><i style={{background:color(+b.entries[0].key)}}/>{b.key} <b>{pct(b.value)}</b></span>)}</div>
      </div>
      <div>
        <div className={css.reading} aria-live="polite">
          <div><strong>{displayName(item)}</strong><b>{pct(item.weight)}</b></div>
          <div><span>{net ? best?.r!=null
            ? <>{t("가장 강한 관계","Strongest link")} · {displayName(best.row)} <b data-sign={Math.sign(best.r)}>{signed(best.r)}</b></>
            : status || t("상관계수 미확인","Correlation unavailable")
            : gap==null ? t("목표 차이 미확인","Gap unavailable") : <>{t("목표","Target")} {pct(item.target)} · {t("차이","Gap")} {signed(gap,1)}%p</>}</span>
            <span>{item.amount}</span></div>
          {item.account && !props.read?.context.scope.startsWith("account:") && displayName(item)===name(item) && <small>{item.account}</small>}
        </div>
        <div className={css.row}>{net ? <Choice value={order} aria-label={t("목록 정렬","List order")} onChange={e=>setOrder(e.target.value)}
          choices={{relation:t("관계 강도순","Strength"),weight:t("비중순","Weight")}}/>
          : <span>{t("보유 종목","Holding")}</span>}<span>{t("비중","Weight")}</span><span>{net?t("상관계수","Correlation"):t("목표 차이","Gap")}</span></div>
        {list.map(({row,i,r})=><Button key={row.key} type="button" variant="bare" className={css.row} aria-pressed={active===i}
          onClick={()=>choose(i)} title={label(i)}>
          <span><i style={{background:color(i)}}/>{displayName(row)}</span>
          <span>{pct(row.weight)}</span>
          {net ? <span data-sign={r==null?undefined:Math.sign(r)}>{active===i?t("기준","Base"):r==null?"—":signed(r)}</span>
            : <span>{props.state!=="ready"||row.target==null?"—":signed(row.weight-row.target,1)+"%p"}</span>}
        </Button>)}
        <details><summary>{t("계산 기준","How this works")}</summary>
          {net && <p>{t("같은 날짜의 원화 수익률로 비교해요. 상관계수의 절댓값이 클수록 관계가 강해요. 거리는 겹침을 피하도록 조정해요. 공통 자료가 없거나 같은 종목인 경우 —로 표시해요.",
            "Compared using KRW returns on matching dates. Larger absolute correlations indicate stronger links. Positions are adjusted to avoid overlap. — indicates missing data or the same instrument.")}</p>}
          {!net && <p>{t("목표 차이는 현재 비중에서 목표 비중을 뺀 값이에요.","Gap is actual weight minus target weight.")}</p>}
          <p>{t("거래 통화는 ETF의 실제 환노출과 다를 수 있어요.","Trading currency may differ from ETF currency exposure.")}</p>
        </details>
      </div>
    </div>
  </div>;
}
