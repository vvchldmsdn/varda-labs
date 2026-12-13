'use client';
import { useState } from 'react';
import { Field, Input } from '@/components/cairn-ui';
import { useMeasuredPlot } from '@/components/use-measured-plot';
import { useI18n } from '@/components/i18n/locale-provider';
import type { LabModel } from '@/lib/cairn-v2/lab-contract';
import styles from './lab.module.css';
import research from './mobile-research.module.css';
import { ResearchComparisonPlot } from './research-comparison-plot';
import { useV38Mobile } from './use-v38-mobile';

export function LabComparisonResult({rows,selectedIndex,onSelect}: {
  rows: LabModel['comparison']['rows']; selectedIndex?:number; onSelect?:(index:number)=>void;
}) {
  const [size, ref] = useMeasuredPlot();
  const mobile = useV38Mobile();
  const [at, setAt] = useState(rows.length - 1);
  const {locale,t} = useI18n();
  const index = Math.min(selectedIndex ?? at, rows.length - 1);
  const select=onSelect ?? setAt;
  const row = rows[index];
  if (!row) return null;
  const width = Math.max(120, size.width || 320);
  const height = Math.round(Math.max(145, Math.min(320, width * (mobile ? .77 : .45))));
  const money = (value: number, signed = false) => value.toLocaleString(locale, {
    maximumFractionDigits:0, signDisplay:signed?'exceptZero':'auto',
  }) + t('원',' KRW');
  const selected = row.serviceDate.replaceAll('-','.');
  const actual = money(row.actualMarketValueKrw);
  const benchmark = money(row.scenarioMarketValueKrw);
  const difference = money(-row.differenceKrw,true);
  return <section className={styles.comparison} aria-label={t('KRW 과거 비교 차트','Historical comparison in KRW')}>
    <div className={research.hero}><small>{t('포트 경로','Portfolio path')}　{selected}</small>
      <strong>{(row.actualMarketValueKrw / 10000).toLocaleString(locale,{ maximumFractionDigits:1 })}<small>{t('만원',' × 10,000 KRW')}</small></strong>
      <span className={research.alternative}>KODEX 200　<b>{(row.scenarioMarketValueKrw / 10000).toLocaleString(locale,{ maximumFractionDigits:1 })}</b> {t('만원',' × 10,000 KRW')}</span></div>
    <span className="sr-only">{actual} · KODEX 200 {benchmark} · {t('포트 − KODEX 200','Portfolio − KODEX 200')} {difference}</span>
    <div className={research.pastStage} ref={ref}><ResearchComparisonPlot rows={rows} at={index} onSelect={select} width={width} height={Math.max(140,size.height || height)} reading={[selected,t("포트","Portfolio")+" "+actual,"KODEX 200 "+benchmark,t("포트 − KODEX 200","Portfolio − KODEX 200")+" "+difference].join(" · ")}/></div>
    <div className={research.pastLegend}><span>{t('포트 경로','Portfolio path')}</span><span>KODEX 200</span><small>{t('같은 기간 · 같은 매매 금액','Same period and trade amounts')}</small></div>
    {!mobile &&
      <Field className={styles.chartControl}><span>{t('관측일 순서','Observation order')}</span>
        <Input type="range" min={0} max={rows.length-1} value={index} disabled={rows.length<2}
          onChange={event=>select(Number(event.target.value))} aria-label={t('비교 날짜','Comparison date')}
          aria-valuetext={[selected, t('실제','Portfolio')+' '+actual,'KODEX 200 '+benchmark,t('차액','Difference')+' '+difference].join(' · ')}/>
      </Field>}
  </section>;
}
