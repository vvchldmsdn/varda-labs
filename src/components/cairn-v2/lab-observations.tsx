import { useState } from "react";
import { Button, FactList, InfoDisclosure, Select } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import type { LabModel } from "@/lib/cairn-v2/lab-contract";
import styles from "./lab-observations.module.css";

const PAGE = 7;
type Rows = LabModel["comparison"]["rows"];

export function LabObservations({ rows, selected, onSelect }: { rows: Rows; selected: number; onSelect?:(day:number)=>void }) {
  const { locale, t } = useI18n();
  const last = Math.max(0, rows.length - PAGE);
  const center = (index: number) => Math.max(0, Math.min(last, index - Math.floor(PAGE / 2)));
  const [local, setLocal] = useState(selected);
  const active = onSelect ? selected : local;
  const setActive = onSelect ?? setLocal;
  const [anchor, setStart] = useState(() => center(selected));
  const start = active<anchor || active>=anchor+PAGE ? center(active) : anchor;
  if (!rows.length) return null;
  const amount = (n: number) => n.toLocaleString(locale, { maximumFractionDigits: 0 });
  const current = rows[active];
  const end = Math.min(start + PAGE, rows.length);
  const jump = (index: number) => { setActive(index); setStart(center(index)); };
  const page = (offset: number) => {
    const next = Math.min(last, Math.max(0, start + offset));
    setStart(next);
    setActive(offset < 0 ? next : Math.min(next + PAGE - 1, rows.length - 1));
  };
  return <section aria-label={t("비교일별 근거 표","Daily evidence")} className={styles.log+" pastDays"}>
    <div className={styles.step+" pastDayStep"}>
      <Button type="button" variant="bare" disabled={!start} onClick={() => page(-PAGE)}>{t("이전","Prev")}</Button>
      <Select aria-label={t("비교일","Comparison date")} value={active} onChange={e => jump(Number(e.target.value))}>
        {rows.map((r,i) => <option value={i} key={r.serviceDate}>{r.serviceDate}</option>)}
      </Select>
      <Button type="button" variant="bare" disabled={end >= rows.length} onClick={() => page(PAGE)}>{t("다음","Next")}</Button>
    </div>
    <div className={styles.scroll+" pastDayRows"} tabIndex={0}>
      <table aria-label={t("비교 평가액 · 원","Comparison values · KRW")}>
        <thead><tr><th>{t("날짜","Date")}</th><th>{t("내 포트","Portfolio")}</th><th>KODEX 200</th></tr></thead>
        <tbody>{rows.slice(start,end).map((row,i) => (
          <tr key={row.serviceDate} data-active={active === start+i}>
            <th scope="row"><Button variant="bare" type="button" aria-label={row.serviceDate} aria-pressed={active===start+i} onClick={() => setActive(start+i)}>
              {row.serviceDate.slice(5).replace("-", ".")}
            </Button></th>
            <td>{amount(row.actualMarketValueKrw)}</td><td>{amount(row.scenarioMarketValueKrw)}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
    <small aria-live="polite">{start+1}–{end} / {rows.length} · KRW</small>
    {current && <>
      <FactList rows={[
        {label:t("내 포트 − KODEX 200","Portfolio − KODEX 200"), value:amount(-current.differenceKrw)+t("원"," KRW")},
        {label:t("가격 관측일","Price date"),value:current.valuationPriceDate},
        {label:t("가격 유지 일수","Days carried"),value:current.valuationCarryDays},
        {label:t("가상 매매 대기","Pending trades"),value:current.hasPendingExecution?t("있음","Yes"):t("없음","No")}
      ]}/>
      <InfoDisclosure summary={t("반올림 전 금액 · 원","Unrounded amounts · KRW")}>
        <FactList rows={[
          { label:t("내 포트","Portfolio"),value:String(current.actualMarketValueKrw) },
          { label:"KODEX 200",value:String(current.scenarioMarketValueKrw) },
          { label:t("차이","Difference"),value:String(-current.differenceKrw) }
        ]}/>
      </InfoDisclosure>
    </>}
  </section>;
}
