"use client";

import { instrumentLabel } from "@/lib/instrument-display";
import {useEffect,useRef,useState,useSyncExternalStore,type CSSProperties,type KeyboardEvent} from 'react';
import type {BetaView} from '@/lib/cairn-v2/read-contract';
import type {PortfolioDashboardHeatmapCell} from '@/lib/cairn-v2/heatmap-model';
import {eventNumber,summaryChangePercent,summaryWon} from '@/lib/cairn-v2/event-display';
import {Button, ChoiceGroup} from '@/components/cairn-ui';
import styles from './holding-heatmap.module.css';
import { HeatmapCellPopover } from './heatmap-cell-popover';
import { useHeatmapFaces } from './use-heatmap-faces';
const compactMedia = '(max-width:760px)';
const isNarrow = () => matchMedia(compactMedia).matches;
function subscribeWidth(callback: () => void) {
 const media = matchMedia(compactMedia);
 media.addEventListener('change', callback);
 return () => media.removeEventListener('change', callback);
}
const basisLabel=(cell:PortfolioDashboardHeatmapCell)=>cell.basis==='live_price'?'가격 등락률':cell.basis==='unit_value'?'단위 평가 변동률':cell.basis==='market_value'?'평가액 변동률':cell.basis==='live_movement'?'현재 평가액 변동률':'변동률 비교 불가';
// Selection/arrow-key behavior and color scale are a limited port of the original
// components/home/holding-movement-heatmap.tsx; no data fetching or graph engines.
export function HoldingHeatmap({view,compact=false,maxDates,adaptive=false,journey=false}:{view:BetaView;compact?:boolean;maxDates?:number;adaptive?:boolean;journey?:boolean}){
 const read=view.domain?.heatmap;
 const [draft,setDraft]=useState<{key:string;holdingId:string;date:string}|null>(null);
 const [days,setDays]=useState(31);
 const [anchor,setAnchor]=useState<{button:HTMLButtonElement;key:string;row:number;cell:number;press:number}|null>(null);
 const vertical = useSyncExternalStore(adaptive ? subscribeWidth : subscribeStatic, adaptive ? isNarrow : desktop, desktop);
 const matrix = useRef<HTMLDivElement>(null);
 const limit = vertical ? 7 : maxDates;
 const start = compact ? limit ? Math.max(0,(read?.history?.dates.length ?? 0)-limit) : 0 : Math.max(0,(read?.history?.dates.length ?? 0)-days);
 const dates = read?.history?.dates.slice(start) ?? [];
 const readKey=JSON.stringify([read?.scopeKey,view.domain?.refreshedAt,read?.history?.rows.map(r=>r.holdingId),dates]);
 useEffect(() => {
   if (!journey) return;
   const selected = matrix.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
   const viewport = matrix.current?.parentElement;
   if (!selected || !viewport) return;
   const tile = selected.getBoundingClientRect();
   const bounds = viewport.getBoundingClientRect();
   const left = bounds.left + parseFloat(getComputedStyle(selected).scrollMarginLeft);
   if (tile.right > bounds.right) viewport.scrollLeft += tile.right - bounds.right;
   else if (tile.left < left) viewport.scrollLeft -= left - tile.left;
 }, [journey, readKey]);
 useHeatmapFaces(matrix, readKey + ":" + vertical);
 if(!read?.history)return <p role="status" className={styles.message}>{read?.message??(view.domain?.state==='loading'?'종목 흐름 확인 중':view.domain?.state==='unauthorized'?'로그인과 조회 범위를 확인해 주세요':'종목 흐름의 저장 이력을 확인하지 못했습니다.')}</p>;
 const history={...read.history,dates,rows:read.history.rows.map(row=>({...row,cells:row.cells.slice(start)}))};
 const repeatedNames=new Set(history.rows.filter((row,index,rows)=>rows.findIndex(other=>instrumentLabel(other)===instrumentLabel(row))!==index).map(row=>instrumentLabel(row)));
 if(!history.rows.length)return <p role="status" className={styles.message}>{read.message}</p>;
 const chosenRow=draft?.key===read.scopeKey ? history.rows.findIndex(row=>row.holdingId===draft.holdingId) : -1;
 const chosenDate=draft ? dates.indexOf(draft.date) : -1;
 const selection = chosenRow >= 0 && chosenDate >= 0 ? {row:chosenRow, cell:chosenDate}
   : journey && dates.length ? {
     row: Math.max(0, chosenRow),
     cell: chosenRow >= 0 && draft && draft.date < dates[0] ? 0 : dates.length - 1,
   } : null;
 const selectedRow=selection?history.rows[selection.row]:null;
 const selectedLabel = selectedRow && (instrumentLabel(selectedRow) +
   (repeatedNames.has(instrumentLabel(selectedRow)) ? " · " + selectedRow.account : ""));
 const selectedCell=selectedRow&&selection?selectedRow.cells[selection.cell]:null;
 const popup=compact && anchor && anchor.key===readKey && anchor.row===selection?.row && anchor.cell===selection.cell ? anchor : null;
 const inlineCell=popup ? null : selectedCell;
 const crossesMonth = journey && dates[0]?.slice(0,7) !== dates.at(-1)?.slice(0,7);
 function choose(row:number,cell:number,button?:HTMLButtonElement){
   if(!read?.history || !history.rows[row] || !dates[cell]) return;
   setDraft({key:read.scopeKey,holdingId:history.rows[row].holdingId,date:dates[cell]});
   setAnchor(previous => compact && !journey && button && typeof button.showPopover === "function" ? {button,key:readKey,row,cell,press:(previous?.press ?? 0)+1} : null);
 }
 function move(event:KeyboardEvent<HTMLButtonElement>,row:number,cell:number){
  const movement:Record<string,number[]>={ArrowDown:[1,0],ArrowLeft:[0,-1],ArrowRight:[0,1],ArrowUp:[-1,0]};const delta=movement[event.key];if(!delta)return;
  event.preventDefault();const nextRow=Math.min(Math.max(row+delta[vertical?1:0],0),history.rows.length-1),nextCell=Math.min(Math.max(cell+delta[vertical?0:1],0),history.dates.length-1);choose(nextRow,nextCell);
  const target=event.currentTarget.closest<HTMLElement>('[data-heatmap-grid]')?.querySelector<HTMLElement>(`[data-row-index="${nextRow}"][data-cell-index="${nextCell}"]`);
  target?.focus({preventScroll:true});
  // Native nearest scrolling honors the sticky label/date margins below.
  target?.scrollIntoView({block:"nearest",inline:"nearest"});
 }
 function tile(rowIndex:number,cellIndex:number){
  const row=history.rows[rowIndex],cell=row.cells[cellIndex];
  if(!cell)return <span key={row.holdingId+':'+history.dates[cellIndex]}/>;
  const selected=selection?.row===rowIndex&&selection.cell===cellIndex;
  const tileText = journey
    ? selected ? summaryChangePercent(cell.changePct).replace('%', '').replace(' ', '') : null
    : cell.changePct===0?'0':cell.changePct===null?!compact?'—':null:selected?summaryChangePercent(cell.changePct):null;
  return <button key={row.holdingId+':'+cell.date} type="button" className={styles.cell} data-heatmap-cell data-heat-face={vertical?`${cellIndex}:${rowIndex}`:`${rowIndex}:${cellIndex}`} data-row-index={rowIndex} data-cell-index={cellIndex} data-change-basis={cell.basis} aria-label={instrumentLabel(row)+' · '+row.account+' · '+(read?.currentDate===cell.date?'현재 ':'')+cell.date+' · '+basisLabel(cell)+' '+summaryChangePercent(cell.changePct)} aria-pressed={selected} tabIndex={selected||(!selection&&rowIndex===0&&cellIndex===0)?0:-1} onClick={event=>choose(rowIndex,cellIndex,event.detail ? event.currentTarget : undefined)} onKeyDown={event=>move(event,rowIndex,cellIndex)} style={heatmapStyle(cell)}><span>{tileText}</span></button>;
 }
 return <div className={styles.surface} data-compact={compact} data-v38-heat={journey || undefined} data-wide={journey && dates.length > 7 || undefined} data-heatmap-state={read.state}>
  {!compact&&<div className={styles.toolbar}><p className={styles.caption}>종목별 평가 변동 · KRW</p><ChoiceGroup label="종목 흐름 기간" appearance="segmented">{[7,14,31].map(value=><Button key={value} variant="selection" type="button" aria-pressed={days===value} onClick={()=>{setDays(value);setDraft(null);}}>{value===31?'전체':`${value}일`}</Button>)}</ChoiceGroup></div>}
  <div className={styles.viewport} role="region" aria-label="종목 흐름 · 가로 탐색">
   <div ref={matrix} className={styles.matrix} data-heatmap-grid data-orientation={vertical?"vertical":"horizontal"} style={{gridTemplateColumns:vertical?`24px repeat(${history.rows.length},minmax(44px,1fr))`:`var(--heatmap-label-width,132px) repeat(${history.dates.length},minmax(var(--heatmap-cell-width,28px),1fr))`} as CSSProperties}>
    <span className={styles.corner}>{crossesMonth ? '월.일' : vertical?dates[0]?.slice(5,7)+'월':compact?journey?dates[0]?.slice(5,7)+"월":<span className={styles.visuallyHidden}>종목 / 날짜</span>:'종목 / 날짜'}</span>
    {vertical ? <>
      {history.rows.map(row=><span className={styles.date} key={row.holdingId} title={instrumentLabel(row)}>{row.ticker || instrumentLabel(row)}</span>)}
      {dates.map((date,cellIndex)=><div className={styles.row} key={date}>
        <span className={styles.date} title={date}>{date.slice(8)}</span>
        {history.rows.map((_,rowIndex)=>tile(rowIndex,cellIndex))}
      </div>)}
    </> : <>
    {history.dates.map((date,index)=><span key={date} title={(read.currentDate===date?'현재 · ':'')+date} className={styles.date}>{journey?crossesMonth?date.slice(5).replace('-','.'):date.slice(8):compact?(index===0||history.dates[index-1].slice(0,7)!==date.slice(0,7)?date.slice(5).replace('-','.'):date.slice(8)):<>{read.currentDate===date?'현재 ':''}{date.slice(5).replace('-','.')}</>}</span>)}
    {history.rows.map((row,rowIndex)=><div className={styles.row} key={row.holdingId}>
     <span className={styles.label} title={instrumentLabel(row)+' · '+row.account}><span className={styles.name}>{instrumentLabel(row)}</span><small className={compact&&!repeatedNames.has(instrumentLabel(row))?styles.visuallyHidden:undefined}>{row.account}</small></span>
     {row.cells.map((_,cellIndex)=>tile(rowIndex,cellIndex))}
    </div>)}
    </>}
   </div>
  </div>
  {!compact&&<div className={styles.legend}><span>하락 <i className={styles.down}/></span><span>0 <i/></span><span>상승 <i className={styles.up}/></span><span>비교 불가 <i className={styles.missing}/></span></div>}
  <div className={styles.readout} data-empty={compact&&!inlineCell} aria-live="polite">{journey && selectedRow && inlineCell ? <><span>{selectedLabel} · {inlineCell.date.slice(5).replace("-",".")}</span><strong data-tone={inlineCell.changePct===null||inlineCell.changePct===0?"neutral":inlineCell.changePct<0?"down":"up"}>{summaryChangePercent(inlineCell.changePct)}</strong></> : selectedRow&&inlineCell?<><p><strong>{instrumentLabel(selectedRow)}</strong> · {selectedRow.account} · {inlineCell.date===read.currentDate?'현재 ':''}{inlineCell.date}<button type="button" onClick={()=>setDraft(null)} aria-label="히트맵 선택 해제">×</button></p><p>{basisLabel(inlineCell)} <strong>{summaryChangePercent(inlineCell.changePct)}</strong>{inlineCell.changePct===null?' · 비교 자료 없음':''}</p>{!compact&&<dl className={styles.facts}>{[['평가액',inlineCell.marketValueKrw],['평가액 변화',inlineCell.changeKrw],['가격 영향',inlineCell.priceChangeKrw],['환율 영향',inlineCell.fxChangeKrw]].map(([name,value])=><div key={String(name)}><dt>{name}</dt><dd title={eventNumber(value as number|null)}>{summaryWon(value as number|null)}</dd></div>)}</dl>}</>:compact?null:<p>종목·날짜를 선택해 자세히 볼 수 있어요.</p>}</div>
  {!journey && (compact||read.state==='partial')&&<p className={styles.caption} role="status">{compact?'KRW 기준':''}{read.state==='partial'?(compact?' · 일부 비교 자료 없음':'일부 날짜의 비교 자료가 없습니다.'):''}</p>}
  {!compact&&<details className={styles.evidence}><summary>날짜·수치의 근거</summary><p>{read.message} · 저장 KRW와 현재 평가를 구분하며 표시 통화로 재환산하지 않습니다. 평가액 변화는 투자 수익률과 다릅니다.</p><p>최근 최대 31일 · 다음 날 오전 7시에 저장한 값을 전날 마감으로 표시합니다.</p>{selectedCell&&<p>원본 비율 {selectedCell.changePct===null?'—':String(selectedCell.changePct)}% · {basisLabel(selectedCell)} · {selectedCell.date===read.currentDate?'현재 평가':'저장 기록'}</p>}</details>}
  {popup && selectedRow && selectedCell &&
    <HeatmapCellPopover key={popup.press} anchor={popup.button} name={instrumentLabel(selectedRow)} account={selectedRow.account} cell={selectedCell} basis={basisLabel(selectedCell)} />}
 </div>;
}
const subscribeStatic = () => () => {};
const desktop = () => false;
function heatmapStyle(cell:PortfolioDashboardHeatmapCell):CSSProperties{
 if(cell.changePct===null)return {'--heat-face-fill':'var(--heat-zero)','--heat-face-grain':'repeating-linear-gradient(135deg,transparent 0 4px,var(--heat-hatch) 4px 5px)'} as CSSProperties;
 const alpha=50+Math.min(1,Math.abs(cell.changePct)/2)*50;
 return {'--heat-face-fill':cell.changePct===0?'var(--heat-zero)':`color-mix(in srgb,var(${cell.changePct>0?'--heat-up':'--heat-down'}) ${alpha}%,var(--heat-zero))`} as CSSProperties;
}
