'use client';
import {useV42} from "./v42/mobile";
import { metricStatus } from "@/lib/cairn-v2/metric-status";
import { useState, type CSSProperties, type ReactNode } from 'react';
import { useMeasuredPlot } from '@/components/use-measured-plot';
import { useI18n } from '@/components/i18n/locale-provider';
import type { LabModel } from '@/lib/cairn-v2/lab-contract';
import styles from './lab.module.css';
import research from './mobile-research.module.css';
import { ResearchComparisonPlot } from './research-comparison-plot';
import { useV38Mobile } from './use-v38-mobile';

export function LabComparisonResult({example,rows,selectedIndex,onSelect,previous,estimated,mobilePeriod}: {
  example?:boolean; rows: LabModel['comparison']['rows']; selectedIndex?:number; onSelect?:(index:number)=>void; previous?:boolean; estimated?:boolean;
  mobilePeriod?: ReactNode;
}) {
  const [size, ref] = useMeasuredPlot();
  const tension = useV42();
  const mobile = useV38Mobile();
  const [at, setAt] = useState(rows.length - 1);
  const {locale,t} = useI18n();
  const index = Math.min(selectedIndex ?? at, rows.length - 1);
  const select=onSelect ?? setAt;
  const row = rows[index];
  if (!row) return null;
  const width = Math.max(120, size.width || 320);
  const height = Math.round(Math.max(145, Math.min(320, width * (mobile ? .77 : .45))));
  const unit = t('원',' KRW');
  const amount = (value: number, signed = false) => value.toLocaleString(locale, {
    maximumFractionDigits:0, signDisplay:signed?'exceptZero':'auto',
  });
  const selected = row.serviceDate.replaceAll('-','.');
  const status = metricStatus(row.actualMarketValueKrw,{estimated});
  const actual = amount(row.actualMarketValueKrw) + unit;
  const benchmark = amount(row.scenarioMarketValueKrw) + unit;
  const delta = amount(-row.differenceKrw, true);
  const difference = delta + unit;
  const plot = <ResearchComparisonPlot rows={rows} at={index} onSelect={select} width={width} height={Math.max(140,size.height || height)}
    mobileReading={tension} reading={[selected,t("포트","Portfolio")+" "+actual,"KODEX 200 "+benchmark,t("포트 − KODEX 200","Portfolio − KODEX 200")+" "+difference].join(" · ")}/>;
  if(tension) return <section className={styles.comparison+" pastCanvas"} aria-label={t('KRW 과거 비교 차트','Historical comparison in KRW')}>
    <div className="pastHero">
      <small>{t("KODEX 200 대비 평가액 차이","Value vs KODEX 200")}{estimated && t(" · 추정"," · Est.")}</small>
      <strong style={{ "--digits": delta.length } as CSSProperties}>{delta.replace(/^-/, "−")}<small>{unit}</small></strong>
      {(previous || row.hasPendingExecution) && <small role="status">{[
        previous && t('이전 기간 결과','Previous period'),
        row.hasPendingExecution && t('가상 매매 대기','Pending trade'),
      ].filter(Boolean).join(" · ")}</small>}
    </div>
    <div className={research.pastStage+" pastStage40"} ref={ref}>{plot}</div>
    <div className="pastKey44"><span>{t("내 포트","Portfolio")}</span><span>KODEX 200</span></div>
    {mobilePeriod}
    <section className="pastRead44">
      <h3>{t("평가액 비교","Valuations")}<small><time dateTime={row.serviceDate}>{selected}</time>{t(" 기준","")}</small></h3>
      <div><span>{t("내 포트","Portfolio")}</span><b>{actual}</b></div>
      <div><span>KODEX 200</span><b>{benchmark}</b></div>
    </section>
    <div className="pastBasis"><small>{t('같은 기간 · 같은 매매 금액','Same period and trade amounts')}{example && t(" · 예시", " · Example")}</small></div>
  </section>;
  return <section className={styles.comparison} aria-label={t('KRW 과거 비교 차트','Historical comparison in KRW')}>
    <div className={research.hero}><small>{t('포트 경로','Portfolio path')}　{selected} · {t(...status.label)}</small>
      <strong>{(row.actualMarketValueKrw / 10000).toLocaleString(locale,{ maximumFractionDigits:1 })}<small>{t('만원',' × 10,000 KRW')}</small></strong>
      <span className={research.alternative}>KODEX 200　<b>{(row.scenarioMarketValueKrw / 10000).toLocaleString(locale,{ maximumFractionDigits:1 })}</b> {t('만원',' × 10,000 KRW')}</span></div>
    <span className="sr-only">{actual} · KODEX 200 {benchmark} · {t('포트 − KODEX 200','Portfolio − KODEX 200')} {difference}</span>
    <div className={research.pastStage} ref={ref}>{plot}</div>
    <div className={research.pastLegend}><span>{t('포트 경로','Portfolio path')}</span><span>KODEX 200</span><small role="status">{row.hasPendingExecution && t('가상 매매 대기 · ','Pending trade · ')}{previous ? t('이전 기간 결과','Previous period') : t('같은 기간 · 같은 매매 금액','Same period and trade amounts')}</small></div>
  </section>;
}
