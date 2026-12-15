import { useI18n } from "@/components/i18n/locale-provider";
import { useState } from "react";
import { Button } from "@/components/cairn-ui";
import type { HoldingSummary } from "./v16-holding-read";
import type { PortfolioDashboardHeatmapRow } from "@/lib/cairn-v2/heatmap-model";
import { instrumentLabel } from "@/lib/instrument-display";
import type { BetaView } from "@/lib/cairn-v2/read-contract";
import { HoldingHeatmap } from "./holding-heatmap";
import s from "./v16-home.module.css";

export function HomeFlow({ view, query = "", preview = false, maxDates = 14, journey = false }: { view: BetaView; query?: string; preview?: boolean; maxDates?: number; journey?: boolean }) {
  const { t } = useI18n();
  const [point, setPoint] = useState<{key:string; index:number} | null>(null);
  const needle = query.trim().toLocaleLowerCase("ko");
  const matches = (row: { name: string; ticker?: string | null; account: string }) =>
    [row.name, row.ticker, row.account].some((text) => text?.toLocaleLowerCase("ko").includes(needle));
  if (view.domain) {
    const read = view.domain.heatmap;
    const history = read?.history;
    if (!read || !history) return <HoldingHeatmap view={view} compact maxDates={maxDates} journey={journey} />;
    const matchesQuery = history.rows.filter(matches);
    if (needle && !matchesQuery.length) return <p className={s.empty}>{t("검색 결과가 없어요.", "No matching holdings.")}</p>;
    const ranked = preview ? rankedHeatmapRows(view.rows.toSorted((a,b) => b.valueKrw - a.valueKrw).map(row => ({
      key:row.key, fullName:row.name, account:row.account, ticker:row.ticker ?? "", market:row.market ?? "",
    })), matchesQuery) : [];
    const rows = preview ? (ranked.length ? ranked : matchesQuery).slice(0, 5) : matchesQuery;
    return (
      <HoldingHeatmap
        view={{ ...view, domain: { ...view.domain, heatmap: { ...read, history: { ...history, rows } } } }}
        compact
        maxDates={maxDates}
        adaptive={preview} journey={journey}
      />
    );
  }
  const matched = view.rows.filter(matches);
  const rows = preview ? matched.slice(0, 5) : matched;
  if (!rows.length) return <p className={s.empty}>{needle ? t("검색 결과가 없어요.", "No matching holdings.") : t("가상 종목 흐름이 없어요.", "No sample observations.")}</p>;
  const count = Math.min(maxDates, Math.max(...rows.map((row) => row.heatmap.length)));
  if (!count) return <p className={s.empty}>{t("가상 종목 흐름이 없어요.", "No sample observations.")}</p>;
  // Identify a sample by its original observation, not its position in the visible window.
  const firstIndex = (row: typeof rows[number]) => Math.max(0, row.heatmap.length - count);
  const selectedRow = rows.find(row => row.key === point?.key);
  const selectedIndex = selectedRow && point ? Math.max(firstIndex(selectedRow), point.index) : -1;
  function sampleLabel(row: typeof rows[number], index: number) {
    const value = row.heatmap[index];
    const number = index - firstIndex(row) + 1;
    return instrumentLabel(row) + " · " + t(number + "번째 가상 관측", "Sample observation " + number) +
      " · " + (value == null ? t("비교 불가", "Unavailable") : value + "%");
  }
  return (
    <div className={s.sampleFlow} data-v38-heat={journey || undefined}>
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
                const index = firstIndex(row) + i;
                const text = sampleLabel(row, index);
                return (
                  <Button
                    variant="bare"
                    type="button"
                    key={index}
                    data-heatmap-cell
                    title={text}
                    aria-label={text}
                    aria-pressed={selectedRow === row && selectedIndex === index}
                    onClick={() => setPoint({key:row.key, index})}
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
      <small aria-live="polite">{selectedRow && selectedIndex < selectedRow.heatmap.length
        ? sampleLabel(selectedRow, selectedIndex) : t("가상 관측 · KRW", "Sample observations · KRW")}</small>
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
