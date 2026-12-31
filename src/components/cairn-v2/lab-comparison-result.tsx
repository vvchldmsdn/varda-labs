'use client';
import { Select } from "@/components/cairn-ui";
import { ChevronDown } from "lucide-react";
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
  const relative = row.scenarioMarketValueKrw > 0
    ? (row.actualMarketValueKrw - row.scenarioMarketValueKrw) / row.scenarioMarketValueKrw
    : null;
  const direction = Math.sign(-row.differenceKrw) * Math.sign(Math.round(Math.abs(row.differenceKrw)));
  const magnitude = relative == null || !Number.isFinite(relative) ? null :
    Math.abs(relative) < .0001 && direction !== 0 ? t("0.01% 미만","less than 0.01%") : Math.abs(relative).toLocaleString(locale, {
    style:"percent", minimumFractionDigits:2, maximumFractionDigits:2,
  });
  const plot = <ResearchComparisonPlot rows={rows} at={index} onSelect={select} width={width} height={Math.max(140,size.height || height)}
    mobileReading={tension} reading={[selected,t("포트","Portfolio")+" "+actual,"KODEX 200 "+benchmark,t("포트 − KODEX 200","Portfolio − KODEX 200")+" "+difference].join(" · ")}/>;
  if(tension) return <section className={styles.comparison+" pastCanvas"} aria-label={t('KRW 과거 비교 차트','Historical comparison in KRW')}>
    <div className="benchmark54">
      <Select presentation="bare" data-launch-origin="" aria-label={t("비교 방식", "Comparison mode")} value="market" onChange={event => {
        if (event.currentTarget.value === "experiment") {
          event.currentTarget.closest("[data-beta-root]")?.querySelector<HTMLButtonElement>('[data-launch54="experiment"]')?.click();
        }
      }}>
        <option value="market">{t("시장과 비교","Market comparison")}</option>
        <option value="experiment">{t("비중 실험","Weight experiment")}</option>
      </Select>
      <ChevronDown size={15} aria-hidden/>
    </div>
    <div className="pastHero">
      <small>{t("내 포트와 KODEX 200의 평가액 차이","Value vs KODEX 200")}{estimated && t(" · 추정"," · Est.")}</small>
      <strong style={{ "--digits": delta.length } as CSSProperties}>{delta.replace(/^-/, "−")}<small>{unit}</small></strong>
      {(previous || row.hasPendingExecution) && <small role="status">{[
        previous && t('이전 기간 결과','Previous period'),
        row.hasPendingExecution && t('가상 매매 대기','Pending trade'),
      ].filter(Boolean).join(" · ")}</small>}
    </div>
    <div className={research.pastStage+" pastStage40"} ref={ref}>{plot}</div>
    <dl className="comparison54" aria-label={t(selected+" 평가액 비교","Values on "+selected)}>
      <div><dt>{t("내 포트","Portfolio")}</dt><dd>{actual}</dd></div>
      <div><dt>KODEX 200</dt><dd>{benchmark}</dd></div>
    </dl>
    <p className="difference54">
      {magnitude === null ? t("두 평가액을 비교할 자료가 부족해요.","Not enough data to compare the two values.") :
        direction === 0 ? t("원 단위 차이가 없어요.","No difference to the nearest won.") : <>
          {t("내 포트 평가액이 KODEX 200보다 ", "My portfolio is ")}
          <b data-sign={direction}>{magnitude}
            {direction > 0 ? t(" 높아요"," higher") : t(" 낮아요"," lower")}</b>{t("."," than KODEX 200.")}
        </>}
      {estimated && t(" (추정)"," (estimated)")}
    </p>
    {mobilePeriod}
    <div className="sr-only">{t('같은 기간 · 같은 매매 금액','Same period and trade amounts')}{example && t(" · 예시", " · Example")}</div>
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
