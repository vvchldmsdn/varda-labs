"use client";
import { Button, Input } from "@/components/cairn-ui";

import { ChevronLeft, ChevronRight, ArrowUp } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import { formatNumber } from "../ui/format";
import type { SimulationPathDetail } from "@/lib/simulation-path-detail";

export function FutureStep({ step, horizon, select, path }: {
  step: number; horizon: number; select: (value: number) => void; path: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { t } = useI18n();
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!bar || bar.closest("dialog")) return;
    const main = bar.closest("main");
    const top = main?.querySelector<HTMLElement>("[data-workspace-bar]");
    const tabs = main?.querySelector<HTMLElement>('[data-research-tabs]');
    if (!top || !tabs) return;
    const panel = bar.closest<HTMLElement>(".futureInline");
    const update = () => {
      const height = top.offsetHeight + tabs.offsetHeight;
      bar.style.setProperty("--future-header", height + "px");
      panel?.style.setProperty("--pinned-asset-top", height + bar.offsetHeight + "px");
    };
    const observer = new ResizeObserver(update);
    observer.observe(top);
    observer.observe(tabs);
    observer.observe(bar);
    update();
    return () => observer.disconnect();
  }, []);
  const portion = 100 * step / Math.max(1, horizon) + "%";
  const stepName = step === 0 ? t("시작", "Start") : t(step + "단계", "Step " + step);
  const label = t("가상 " + step + "단계", "Simulated step " + step);
  function toChart() {
    const root = ref.current?.closest("[data-mobile-reading]");
    const el = root?.querySelector("[data-fan-readout]");
    if (!el) return;
    const still = el.closest("[data-reduced=true]") || matchMedia("(prefers-reduced-motion:reduce)").matches;
    root?.querySelector<SVGSVGElement>("[data-fan-plot] svg")?.focus({ preventScroll: true });
    el.scrollIntoView({ block: "start", behavior: still ? "instant" : "smooth" });
  }
  return <div className="futureScrub" ref={ref} role="group" aria-label={t("가상 시점 이동", "Move through the selected path")}>
    <div className="futureWhen">
      <strong>{t("경로 ", "Path ")}{path + 1}</strong>
      <span>{label}</span>
    </div>
    <Button variant="bare" className="futureBack" type="button" onClick={toChart} aria-label={t("선택한 시점의 그래프로 이동", "Back to selected point on chart")}>
      <ArrowUp size={14} aria-hidden="true"/>{t("그래프", "Chart")}
    </Button>
    <div className="futureStepTrack">
      <Button variant="bare" type="button" disabled={step <= 0} onClick={() => select(step - 1)} aria-label={t("이전 시점", "Previous step")}><ChevronLeft size={17}/></Button>
      <div className="corrTrack">
        <div className="corrRail" aria-hidden="true"><i style={{ width: portion }}/><b style={{ left: portion }}>{stepName}</b></div>
        <Input presentation="bare" type="range" min={0} max={horizon} step={1} aria-label={t("경로 시점", "Path step")}
          aria-valuetext={label} value={step} onChange={event => select(event.currentTarget.valueAsNumber)}/>
      </div>
      <Button variant="bare" type="button" disabled={step >= horizon} onClick={() => select(step + 1)} aria-label={t("다음 시점", "Next step")}><ChevronRight size={17}/></Button>
    </div>
  </div>;
}

export function FutureEconomy({ factors, step }: {
  factors: Array<SimulationPathDetail["factors"][number] & { value: number }>; step: number;
}) {
  const { t } = useI18n();
  const labels: Record<string, string> = {
    usdkrw: t("원·달러", "USD/KRW"), fx: t("참고 환율", "Reference FX"),
    us_10y_yield: t("미국 10년물", "US 10Y"), us_10y2y_curve: t("10년−2년", "10Y−2Y"),
    usRate: t("미국 목표금리 중간값", "US target midpoint"), krRate: t("한국 기준금리", "BOK base rate"),
    inflation: t("미국 물가 전년비", "US CPI YoY"), production: t("미국 산업생산 전년비", "US production YoY"),
  };
  const number = (value: number) => formatNumber(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return <section className="futureEconomy">
    <h4>{t("경제지표", "Indicators")}<small>{step === 0 ? t("출발 시점", "At start") : t("가상 값 · 시작 대비", "Simulated · since start")}</small></h4>
    {!factors.length ? <p>— {t("제공된 지표가 없어요.", "No indicators supplied.")}</p> :
      <dl>{factors.map(({ key, label, unit, value, values }) => {
        const valid = Number.isFinite(value);
        const delta = step > 0 && valid && Number.isFinite(values[0]) ? Number((value - values[0]).toFixed(2)) : null;
        const suffix = unit === "KRW / USD" ? t("원/달러", "KRW/USD") : unit === "pp" ? t("%p", "pp") : unit;
        return <div key={key} style={{ overflowWrap: "anywhere" }}>
          <dt>{labels[key] ?? label}</dt>
          <dd>{valid ? <>{number(value)}<small>{suffix}</small></> : "—"}</dd>
          <dd className="futureDelta">{delta == null ? "—" : (delta > 0 ? "+" : "") + number(delta || 0) + (unit === "%" ? t("%p", "pp") : suffix)}</dd>
        </div>;
      })}</dl>}
  </section>;
}
