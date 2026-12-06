import { useI18n } from "@/components/i18n/locale-provider";
import { useState } from "react";
import { Button } from "@/components/cairn-ui";
import type { HoldingSummary } from "./v16-holding-read";
import type { PortfolioDashboardHeatmapRow } from "@/lib/cairn-v2/heatmap-model";
import mobile from "./v19-holdings.module.css";
import { instrumentLabel } from "@/lib/instrument-display";
import type { BetaView } from "@/lib/cairn-v2/read-contract";
import { HoldingHeatmap } from "./holding-heatmap";
import s from "./v16-home.module.css";

export function HomeFlow({ view, query = "", preview = false, maxDates = 14 }: { view: BetaView; query?: string; preview?: boolean; maxDates?: number }) {
  const { t } = useI18n();
  const [point, setPoint] = useState<string | null>(null);
  const needle = query.trim().toLocaleLowerCase("ko");
  const matches = (row: { name: string; ticker?: string | null; account: string }) =>
    [row.name, row.ticker, row.account].some((text) => text?.toLocaleLowerCase("ko").includes(needle));
  if (view.domain) {
    const read = view.domain.heatmap;
    const history = read?.history;
    if (!read || !history) return <HoldingHeatmap view={view} compact maxDates={maxDates} />;
    const matchesQuery = history.rows.filter(matches);
    if (needle && !matchesQuery.length) return <p className={s.empty}>{t("검색 결과가 없어요.", "No matching holdings.")}</p>;
    const rows = preview ? matchesQuery.slice(0, 5) : matchesQuery;
    return (
      <HoldingHeatmap
        view={{ ...view, domain: { ...view.domain, heatmap: { ...read, history: { ...history, rows } } } }}
        compact
        maxDates={maxDates}
      />
    );
  }
  const matched = view.rows.filter(matches);
  const rows = preview ? matched.slice(0, 5) : matched;
  if (!rows.length) return <p className={s.empty}>{needle ? t("검색 결과가 없어요.", "No matching holdings.") : t("가상 종목 흐름이 없어요.", "No sample observations.")}</p>;
  const count = Math.min(maxDates, Math.max(...rows.map((row) => row.heatmap.length)));
  if (!count) return <p className={s.empty}>{t("가상 종목 흐름이 없어요.", "No sample observations.")}</p>;
  return (
    <div className={s.sampleFlow}>
      <div className={s.sampleScroll} role="region" aria-label={t("가상 종목 흐름", "Sample holding performance")}>
        <div
          data-heatmap-grid
          style={{
            gridTemplateColumns:
              "var(--heatmap-label-width,116px) repeat(" + count + ",minmax(var(--heatmap-cell-width,26px),1fr))",
          }}
        >
          <small>{t("관측 순서", "Observation")}</small>
          {Array.from({ length: count }, (_, i) => (
            <small key={i}>{i + 1}</small>
          ))}
          {rows.map((row) => (
            <div className={s.sampleRow} key={row.key}>
              <span>{instrumentLabel(row)}</span>
              {row.heatmap.slice(-count).map((value, i) => {
                const text =
                  instrumentLabel(row) +
                  " · " +
                  t((i + 1) + "번째 가상 관측", "Sample observation " + (i + 1)) +
                  " · " +
                  (value == null ? t("비교 불가", "Unavailable") : value + "%");
                return (
                  <Button
                    variant="bare"
                    type="button"
                    key={i}
                    data-heatmap-cell
                    title={text}
                    aria-label={text}
                    aria-pressed={point === text}
                    onClick={() => setPoint(text)}
                    style={{
                      background:
                        value == null
                          ? "repeating-linear-gradient(135deg,transparent 0 3px,var(--v16-line) 3px 4px)"
                          : "color-mix(in srgb,var(" +
                            (value < 0 ? "--negative" : "--accent") +
                            ") " +
                            Math.min(80, 23 + Math.abs(value) * 15) +
                            "%,var(--v16-surface))",
                    }}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <small aria-live="polite">{point ?? t("가상 관측 · KRW", "Sample observations · KRW")}</small>
    </div>
  );
}

type FlowIdentity = Pick<HoldingSummary, "key" | "fullName" | "ticker" | "market" | "account">;

/** Legacy reads redact IDs. Only a unique match for the same account and instrument is usable. */
export function rankedHeatmapRows(
  ranked: readonly FlowIdentity[],
  history: readonly PortfolioDashboardHeatmapRow[],
  allHoldings: readonly FlowIdentity[] = ranked,
) {
  return ranked.flatMap(holding => {
    const byId = history.find(row => row.holdingId === holding.key);
    if (byId) return [byId];
    if (!holding.account || !holding.market) return [];
    const uniqueHolding = !allHoldings.some(other => other.key !== holding.key &&
      other.account === holding.account && other.market === holding.market &&
      other.ticker === holding.ticker && other.fullName === holding.fullName);
    if (!uniqueHolding) return [];
    const matches = history.filter(row => row.account === holding.account && row.market === holding.market &&
      (row.ticker ?? "") === holding.ticker && row.name === holding.fullName);
    return matches.length === 1 ? matches : [];
  });
}

export function MobileHoldingFlow({view, ranked, allHoldings}: {
  view: BetaView;
  ranked: readonly FlowIdentity[];
  allHoldings: readonly FlowIdentity[];
}) {
  const {t} = useI18n();
  const read = view.domain?.heatmap;
  let body;
  let matchedCount = 0;
  if (view.domain) {
    if (read?.history) {
      const rows = rankedHeatmapRows(ranked, read.history.rows, allHoldings);
      matchedCount = rows.length;
      if (matchedCount && read.history.dates.length) {
        const scoped = {...view, domain:{...view.domain, heatmap:{...read, history:{...read.history, rows}}}};
        body = <HoldingHeatmap view={scoped} compact maxDates={7}/>;
      }
    }
  } else {
    const rows = ranked.flatMap(holding => view.rows.filter(row => row.key === holding.key));
    matchedCount = rows.length;
    if (matchedCount) body = <HomeFlow view={{...view,rows}} maxDates={7}/>;
  }
  if (!body) return <p className={mobile.note} role="status">{t("비교할 종목 이력이 없어요.","No comparable holding history.")}</p>;
  return <div className={mobile.matrix}>
    {body}
    {matchedCount < ranked.length && <p className={mobile.note}>{t("일부 종목의 이력을 확인할 수 없어요.", "History is unavailable for some holdings.")}</p>}
    <div className={mobile.scale}><span>{t("하락", "Down")}</span><i/><i/><i/><i/><i/><span>{t("상승", "Up")}</span>
      <b aria-hidden/><span>{t("비교 없음", "No comparison")}</span></div>
  </div>;
}
