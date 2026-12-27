"use client";
import { Field, Button, Select } from "@/components/cairn-ui";

import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/components/i18n/locale-provider";
import type { ReadState } from "@/lib/cairn-v2/read-contract";
import { HoldingReadStatus, type HoldingSummary } from "../v16-holding-read";
import type { dailyMovements } from "../v16-home-summary";
import { usePercent } from "./tension-readouts";

type Move = ReturnType<typeof dailyMovements>[number];

function indexedChanges(movements: Move[]) {
  const changes = new Map<string, Move | null>();
  function add(key: string, move: Move) {
    changes.set(key, changes.has(key) ? null : move);
  }
  for (const move of movements) {
    if ("identityStatus" in move) {
      if (move.identityStatus !== "matched") continue;
      if (move.holdingKey) add(move.holdingKey, move);
      // Legacy and structure reads use this exact account/instrument tuple.
      if (move.account && move.market)
        add(JSON.stringify([move.account, move.market, move.currency, move.ticker, move.name]), move);
    } else add(move.key, move);
  }
  return changes;
}

function largestFirst(a: number | null, b: number | null) {
  if (a == null || !Number.isFinite(a)) return Number(b != null && Number.isFinite(b));
  return b == null || !Number.isFinite(b) ? -1 : b - a;
}

function behaviour(el: HTMLElement) {
  return matchMedia("(prefers-reduced-motion:reduce)").matches || el.closest("[data-reduced=true]")
    ? "instant"
    : "smooth";
}
function pinAt(root: HTMLElement) {
  return parseFloat(getComputedStyle(root.querySelector("thead")!).top) || 61;
}

export function Positions({
  rows,
  movements,
  money,
  amount,
  unit,
  state,
  partial,
}: {
  rows: HoldingSummary[];
  movements: Move[];
  money: (n: number) => string;
  amount: string;
  unit: string;
  state: ReadState;
  partial: boolean;
}) {
  const { t, locale } = useI18n();
  const percent = usePercent();
  const [sort, choose] = useState("value");
  const [stuck, setStuck] = useState(false);
  const [bar, placeBar] = useState<HTMLElement | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  function changeOrder(e: ChangeEvent<HTMLSelectElement>) {
    choose(e.target.value);
    const table = e.currentTarget.closest<HTMLElement>(".positions")!;
    const y = table.getBoundingClientRect().top;
    const top = pinAt(table);
    if (y < top) window.scrollBy({ top: y - top, behavior: behaviour(table) });
  }
  useEffect(() => {
    const root = ref.current!;
    const first = root.closest("[data-v38-mobile-home]")!.querySelector<HTMLElement>(".firstScreen")!;
    const table = root.querySelector<HTMLElement>(".positions")!;
    const hero = first.querySelector("section")!;
    let task = 0;
    const clamp = (n: number) => Math.min(1, Math.max(0, n));
    function onScroll() {
      if (task) return;
      task = requestAnimationFrame(() => {
        task = 0;
        const pin = pinAt(table);
        const k = clamp(window.scrollY / Math.max(1, hero.clientHeight - 35));
        const fold = clamp(window.scrollY / 165);
        root.style.setProperty("--seam", String(1 - fold * fold * (3 - 2 * fold)));
        hero.style.setProperty("--shrinking", String(k));
        const y = table.getBoundingClientRect().top;
        table.dataset.pinned = String(y <= pin);
        table.style.setProperty("--crop", Math.max(0, pin - y) + "px");
        setStuck(k >= 0.62);
        placeBar(first.closest("main")?.querySelector<HTMLElement>("[data-workspace-bar]") ?? null);
        hero.inert = k > 0.9;
      });
    }
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(task);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      hero.inert = false;
      hero.style.removeProperty("--shrinking");
    };
  }, []);
  const changes = indexedChanges(movements);
  const names = new Set<string>(),
    duplicates = new Set<string>();
  const list = rows
    .map((row) => {
      if (names.has(row.name)) duplicates.add(row.name);
      names.add(row.name);
      const key = row.accountId && row.assetId ? JSON.stringify([row.accountId, row.assetId]) : null;
      // A different holding in this account may have the same ticker and label.
      // Only rows without IDs use the legacy account/market tuple.
      const move = changes.get(key ?? row.key);
      const change = move?.changeKrw ?? null;
      return { row, pct: move?.returnPct ?? null, change, impact: change == null ? null : Math.abs(change) };
    })
    .sort((a, b) =>
      sort === "name"
        ? a.row.name.localeCompare(b.row.name, locale)
        : sort === "pct"
          ? largestFirst(a.pct, b.pct)
          : sort === "impact"
            ? largestFirst(a.impact, b.impact)
            : largestFirst(a.row.rawValue, b.row.rawValue),
    );
  const large = amount.length > 16 || rows.some((row) => row.amount.length > 16);
  const title = t("보유 종목", "Holdings");
  return (
    <div className="explore" ref={ref} data-count={list.length}>
      {bar &&
        createPortal(
          <Button variant="bare"
            type="button"
            className="miniValue"
            aria-label={
              t("맨 위로", "Back to top") +
              " · " +
              (partial ? t("확인 소계", "Subtotal") : t("평가액", "Value")) +
              " " +
              amount +
              unit
            }
            aria-hidden={!stuck}
            tabIndex={stuck ? 0 : -1}
            data-active={stuck}
            data-wide={amount.length > 12}
            onClick={(e) => window.scrollTo({ top: 0, behavior: behaviour(e.currentTarget) })}
          >
            {amount}
            {amount !== "—" && (
              <small>
                {unit}
                {partial && " · " + t("소계", "subtotal")}
              </small>
            )}
          </Button>,
          bar,
        )}
      <section className="positions" data-large={large} aria-label={title}>
        <table>
          <thead>
            <tr>
              <th colSpan={3}>
                <header>
                  <h2>
                    {title} <small>{list.length || (state === "empty" ? 0 : "—")}</small>
                  </h2>
                  <Field presentation="bare">
                    <Select presentation="bare" aria-label={t("보유 종목 정렬", "Sort holdings")} value={sort} onChange={changeOrder}>
                      <option value="value">{t("평가액순", "Value")}</option>
                      <option value="pct">{t("등락률순", "Return")}</option>
                      <option value="impact">{t("변동액 크기순", "Absolute change")}</option>
                      <option value="name">{t("이름순", "Name")}</option>
                    </Select>
                    <svg viewBox="0 0 12 8" width="12" height="8" aria-hidden="true">
                      <path d="M1 1L6 6L11 1" stroke="currentColor" strokeWidth="1.5" fill="none" />
                    </svg>
                  </Field>
                </header>
              </th>
            </tr>
            <tr>
              <th scope="col">
                {state === "partial" ? t("소계 내 비중", "Subtotal wt.") : t("종목 · 비중", "Holding · wt.")}
              </th>
              <th scope="col">
                {t("평가액", "Value")}
                {large ? " · " + unit : ""}
              </th>
              <th scope="col">{t("오늘의 변동", "Today")}</th>
            </tr>
          </thead>
          <tbody>
            {list.map(({ row, pct, change }) => {
              const value = row.amount.endsWith(row.unit) ? row.amount.slice(0, -row.unit.length) : row.amount;
              const delta = change == null ? "—" : money(change);
              return (
                <tr key={row.key}>
                  <th scope="row" style={{ whiteSpace: "normal", overflowWrap: "anywhere" }}>
                    {row.name}
                    {duplicates.has(row.name) && (
                      <small>{row.account ?? t("계좌 미확인", "Unknown account")}</small>
                    )}
                    <small>
                      {row.weight != null && Number.isFinite(row.weight) ? row.weight.toFixed(1) + "%" : "—"}
                    </small>
                  </th>
                  <td>
                    {value}
                    {value !== "—" && <span>{unit}</span>}
                  </td>
                  <td data-sign={pct != null && Number.isFinite(pct) ? Math.sign(pct) : undefined}>
                    {percent(pct)}
                    <small>
                      {delta}
                      {delta !== "—" && " " + unit}
                    </small>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!list.length && <HoldingReadStatus state={state} className="emptyHome40" />}
        {unit === "USD" && <small>{t("등락률은 원화 기준", "Returns in KRW")}</small>}
      </section>
    </div>
  );
}
