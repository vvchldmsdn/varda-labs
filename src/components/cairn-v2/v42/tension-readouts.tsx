"use client";
import { Button } from "@/components/cairn-ui";
import { Fragment, useState, type CSSProperties } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import { instrumentLabel } from "@/lib/instrument-display";
import type { BetaView } from "@/lib/cairn-v2/read-contract";
import { recentHeat } from "@/lib/mobile-v42";

export function usePercent() {
  const { t } = useI18n();
  return (value: number | null) => {
    if (value == null || !Number.isFinite(value)) return "—";
    const sign = value < 0 ? "−" : value > 0 ? "+" : "";
    return (
      sign + (value !== 0 && Math.abs(value) < 0.005 ? t("0.01% 미만", "<0.01%") : Math.abs(value).toFixed(2) + "%")
    );
  };
}
const tone = (v: number | null) => (v == null || v === 0 ? "neutral" : v > 0 ? "up" : "down");

export function WeekHeat({ view, days, period }: { view: BetaView; days: 7 | 14; period: (days: 7 | 14) => void }) {
  const { t } = useI18n();
  const percent = usePercent();
  const [point, choose] = useState<{ key: string; date: string } | null>(null);
  const read = view.domain?.heatmap;
  const history = read?.history;
  if (!history?.rows.length || !history.dates.length || read?.state === "unavailable")
    return (
      <p role="status">{read?.message || t("흐름을 비교할 종목이 없어요.", "No comparable holding history.")}</p>
    );
  const { dates, rows } = recentHeat(history, days);
  const identified = rows.map(({ row, values }) => ({
    key: JSON.stringify([row.account, row.holdingId]),
    name: instrumentLabel(row),
    account: row.account,
    values,
  }));
  const selected = identified.find((item) => item.key === point?.key) ?? identified[0];
  const index = point && dates.includes(point.date) ? dates.indexOf(point.date) : dates.length - 1;
  const value = selected.values[index];
  const unavailable = t("비교 없음", "Unavailable");
  const label = (item: typeof selected) => [item.name, item.account].filter(Boolean).join(" · ");
  return (
    <div className="weeks40">
      <header>
        <span>{t("일별 등락률", "Daily returns")} · KRW</span>
        <div role="group" aria-label={t("종목 흐름 기간", "Trend period")}>
          {([7, 14] as const).map((n) => (
            <Button variant="bare"
              key={n}
              type="button"
              aria-pressed={days === n}
              onClick={() => {
                period(n);
                if (index < dates.length - n) choose({ key: selected.key, date: dates[dates.length - n] });
              }}
            >
              {n}
              {t("일", "d")}
            </Button>
          ))}
        </div>
      </header>
      <div className="selection40" aria-live="polite">
        <span className="heatIdentity">
          <span title={label(selected)}>{label(selected)}</span>
          <time dateTime={dates[index]}>{dates[index]}</time>
        </span>
        <strong data-tone={tone(value)}>{value == null ? unavailable : percent(value)}</strong>
      </div>
      {(dates.length > 7 ? [0, dates.length - 7] : [0]).map((from) => {
        const week = dates.slice(from, from === 0 && dates.length > 7 ? dates.length - 7 : dates.length);
        return (
          <div
            className="week40"
            key={week[0]}
            style={{ gridTemplateColumns: "44px repeat(" + week.length + ",minmax(0,1fr))" }}
          >
            <span>{t("월/일", "M/D")}</span>
            {week.map((date) => (
              <span key={date}>{date.slice(5).replace("-", "/").replace(/^0/, "")}</span>
            ))}
            {identified.map((item, rowIndex) => (
              <Fragment key={item.key}>
                <b
                  title={label(item)}
                  style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                >
                  {item.name}
                </b>
                {week.map((date, k) => {
                  const v = item.values[from + k];
                  return (
                    <Button variant="bare"
                      key={date}
                      type="button"
                      aria-label={label(item) + " " + date + " " + (v == null ? unavailable : percent(v))}
                      aria-pressed={item === selected && date === dates[index]}
                      data-heatmap-cell=""
                      data-row-index={rowIndex}
                      data-cell-index={from + k}
                      data-tone={tone(v)}
                      onKeyDown={event => {
                        const column = from + k;
                        const next: Record<string, [number, number]> = {
                          ArrowLeft: [rowIndex, column - 1], ArrowRight: [rowIndex, column + 1],
                          ArrowUp: [rowIndex - 1, column], ArrowDown: [rowIndex + 1, column],
                          Home: [rowIndex, 0], End: [rowIndex, dates.length - 1],
                        };
                        const target = next[event.key];
                        if (!target) return;
                        event.preventDefault();
                        const [r, col] = target;
                        if (!identified[r] || !dates[col]) return;
                        choose({ key: identified[r].key, date: dates[col] });
                        event.currentTarget.closest(".weeks40")?.querySelector<HTMLButtonElement>(
                          '[data-row-index="' + r + '"][data-cell-index="' + col + '"]'
                        )?.focus();
                      }}
                      onClick={() => choose({ key: item.key, date })}
                      style={{ "--power": v == null ? 0 : Math.min(1, 0.13 + 0.43 * Math.abs(v)) } as CSSProperties}
                    >
                      {v == null ? "—" : v === 0 ? "0" : null}
                    </Button>
                  );
                })}
              </Fragment>
            ))}
          </div>
        );
      })}
      <footer>
        −2%
        <i />
        +2%<span>— {unavailable}</span>
      </footer>
    </div>
  );
}
