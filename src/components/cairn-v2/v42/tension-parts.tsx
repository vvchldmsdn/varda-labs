"use client";
import { Button } from "@/components/cairn-ui";
import { useCallback, useLayoutEffect, useRef, type RefObject, type CSSProperties } from "react";
import { Pencil } from "lucide-react";
import { useI18n } from "@/components/i18n/locale-provider";
import { instrumentLabel } from "@/lib/instrument-display";
import { movementPreview } from "@/lib/mobile-v42";
import { lockBackground, type ExpansionOrigin } from "../beta-dialog";
import type { dailyMovements } from "../v16-home-summary";
import type { useV16InvestmentDraft } from "../v16-investment-draft";
import { usePercent } from "./tension-readouts";

type Move = ReturnType<typeof dailyMovements>[number];
const clamp = (x: number, min = 0, max = 1) => Math.max(min, Math.min(max, x));
// Both steps are part of one outline. Smooth S curves share tangents at the shoulders.
function silhouette(w: number, h: number, lift: number, cut = 0, r = 30, pull = 0) {
  const m = w * 0.5,
    q = Math.min(lift * 0.56, w * 0.091),
    b = h - lift;
  r = Math.min(r, (h - lift) * 0.36, w * 0.14);
  const a = r * 0.59,
    n = cut;
  const upper = r + n * (82 - r),
    rightSpan = b - r - upper,
    leftSpan = h - lift - 2 * r;
  const waist = Math.max(0, Math.min(pull, w * 0.11, rightSpan * 0.26));
  // Matched opposing shoulders, independent of the portfolio ring.
  const lower = ["H", m + q, "C", m - q * 0.55, b, m + q * 0.55, h, m - q, h];
  return [
    "M",
    r,
    lift,
    "H",
    m - q,
    "C",
    m + q * 0.55,
    lift,
    m - q * 0.55,
    0,
    m + q,
    0,
    "H",
    w - r - n * 55,
    "C",
    w - r - n * 55 + a,
    0,
    w - n * 55,
    r - a,
    w - n * 55,
    r,
    "C",
    w - n * 55,
    r + n * 16,
    w - 46 * n,
    r + n * (54 - r),
    w - 29 * n,
    r + n * (54 - r),
    "C",
    w - 12 * n,
    r + n * (54 - r),
    w,
    r + n * (62 - r),
    w,
    r + n * (82 - r),
    "C",
    w,
    upper + rightSpan * 0.28,
    w - waist,
    upper + rightSpan * 0.32,
    w - waist,
    upper + rightSpan * 0.5,
    "C",
    w - waist,
    upper + rightSpan * 0.72,
    w,
    b - r - rightSpan * 0.2,
    w,
    b - r,
    "C",
    w,
    b - r + a,
    w - r + a,
    b,
    w - r,
    b,
    ...lower,
    "H",
    r,
    "C",
    r - a,
    h,
    0,
    h - r + a,
    0,
    h - r,
    "C",
    0,
    h - r - leftSpan * 0.25,
    waist,
    h - r - leftSpan * 0.3,
    waist,
    h - r - leftSpan * 0.5,
    "C",
    waist,
    h - r - leftSpan * 0.68,
    0,
    lift + r + leftSpan * 0.24,
    0,
    lift + r,
    "C",
    0,
    lift + r - a,
    r - a,
    lift,
    r,
    lift,
    "Z",
  ].join(" ");
}
export function Edge() {
  return (
    <svg className="edge" aria-hidden="true" width="100%" height="100%">
      <path />
    </svg>
  );
}
function outline(el: HTMLElement, w: number, h: number, lift: number, cut = 0, r = 30, pull = 0) {
  const d = silhouette(w, h, lift, cut, r, pull);
  el.style.clipPath = 'path("' + d + '")';
  el.querySelector(".edge path")?.setAttribute("d", d);
}
export function LiquidButton({
  rows,
  unit,
  money,
  onOpen,
}: {
  rows: Move[];
  unit: string;
  money: (value: number) => string;
  onOpen: (trigger: HTMLElement) => void;
}) {
  const { t } = useI18n();
  const pct40 = usePercent();
  const el = useRef<HTMLButtonElement>(null);
  const { left, right, rising, falling, unchanged } = movementPreview(rows);
  const both = !!left;
  const items = [left, right].filter((r): r is Move => r !== null);
  const counts = [
    t("상승 ", "Up ") + rising,
    t("하락 ", "Down ") + falling,
    unchanged ? t("보합 ", "Flat ") + unchanged : "",
  ].filter(Boolean);
  const label = (row: Move) => {
    const name = instrumentLabel(row);
    const account = ("accountLabel" in row && row.accountLabel) || row.account;
    return account && items.some((other) => other !== row && instrumentLabel(other) === name)
      ? name + " · " + account
      : name;
  };
  useLayoutEffect(() => {
    const b = el.current!;
    function refresh() {
      const box = b.getBoundingClientRect();
      const dy = both ? b.querySelector(".quote.low")!.getBoundingClientRect().top - box.top : 0;
      b.dataset.lift = String(dy);
      outline(b, box.width, box.height, dy, 0, 28);
    }
    const ob = new ResizeObserver(refresh);
    ob.observe(b);
    refresh();
    return () => ob.disconnect();
  }, [both]);
  return (
    <div className="fused" data-pair={both}>
      {items.length > 0 && (
        <div aria-hidden="true" className="moveTitle" onClick={() => el.current?.click()}>
          <span data-sign="1">{counts[0]}</span>
          <i />
          <span data-sign="-1">{counts[1]}</span>
          {unchanged > 0 && <small>{counts[2]}</small>}
        </div>
      )}
      <Button variant="bare"
        type="button"
        ref={el}
        data-mobile-movement
        className="morph"
        aria-haspopup="dialog"
        aria-label={[
          t("종목별 변동", "Holding changes"),
          ...counts,
          ...(!items.length ? [t("비교 상태 보기", "View comparison status")] : []),
          ...items.map(
            (r) =>
              (r === left ? t("최저 ", "Lowest ") : t("최고 ", "Highest ")) + label(r) + " " + pct40(r.returnPct),
          ),
        ].join(" · ")}
        onClick={(e) => onOpen(e.currentTarget)}
      >
        <Edge />
        {items.map((r, i) => (
          <span
            key={r.key}
            data-key={r.key}
            className={"quote " + (both && !i ? "low" : "high")}
            data-trend={r.returnPct === 0 ? "neutral" : r.returnPct! > 0 ? "up" : "down"}
          >
            <span className="stockName">{label(r)}</span>
            <b>{pct40(r.returnPct)}</b>
            <small>
              {money(r.changeKrw)}
              {money(r.changeKrw) !== "—" && " " + unit}
            </small>
          </span>
        ))}
        {!items.length && <span>{t("비교 상태 보기", "View comparison status") + " ›"}</span>}
      </Button>
    </div>
  );
}
export function Invest({
  draft,
  onEdit,
  onCalculate,
}: {
  draft: ReturnType<typeof useV16InvestmentDraft>;
  onEdit: (button: HTMLElement) => void;
  onCalculate: (button: HTMLElement) => void;
}) {
  const { t } = useI18n();
  const num = draft?.won == null ? null : Number(draft.won) / 10000;
  const fmt = num == null ? "—" : num.toLocaleString("ko-KR", { maximumFractionDigits: 4 });

  return (
    <article className="investTile" data-beta-card="contribution" id="beta-mobile-contribution">
      <Button variant="bare"
        type="button"
        className="changeCash"
        aria-label={t("추가 투자 금액 설정 · " + fmt + "만원", "Investment amount · " + fmt + " × ₩10k")}
        aria-haspopup="dialog"
        onClick={(e) => onEdit(e.currentTarget)}
      >
        <span>
          {t("추가 투자", "Invest")} <Pencil size={11} strokeWidth={1.7} />
        </span>
        <strong style={{ "--digits": fmt.length } as CSSProperties}>
          {fmt}
          <small>{t("만원", "× ₩10k")}</small>
        </strong>
      </Button>
      <Button variant="bare"
        type="button"
        className="runCalc"
        data-mobile-calculate
        aria-haspopup="dialog"
        onClick={(e) => onCalculate(e.currentTarget)}
      >
        {t("계산", "Plan")}
      </Button>
    </article>
  );
}
export function useLiquid({
  dialog,
  origin,
  onClosed,
  enabled,
}: {
  dialog: RefObject<HTMLDialogElement | null>;
  origin: ExpansionOrigin & { focusBack?: HTMLElement };
  onClosed: () => void;
  enabled: boolean;
}) {
  const exit = useRef<(() => void) | null>(null);
  const latest = useRef(onClosed);
  useLayoutEffect(() => {
    latest.current = onClosed;
  }, [onClosed]);
  useLayoutEffect(() => {
    if (!enabled || !dialog.current) return;
    const node = dialog.current,
      src = origin.trigger;
    const card = node.querySelector<HTMLElement>("[data-flight-card]")!,
      pane = node.querySelector<HTMLElement>("[data-beta-panel-scroll]")!;
    const button = node.querySelector<HTMLElement>(".outsideX")!;
    if (!button || !card || !pane) return;
    let frame = 0,
      closing = false,
      done = false,
      progress = 0;
    const unlock = lockBackground();
    node.showModal();
    button.focus({ preventScroll: true });
    const reduce = matchMedia("(prefers-reduced-motion:reduce)");
    const travel = document.createElement("div");
    travel.className = "inFlight";
    travel.setAttribute("aria-hidden", "true");
    const edge = card.querySelector(".edge")!.cloneNode(true);
    travel.append(edge);
    node.append(travel);
    const fade = () => {
      const below = pane.scrollHeight - pane.clientHeight - pane.scrollTop > 5;
      pane.dataset.fade = below ? "true" : "false";
    };
    function finish() {
      if (done) return;
      done = true;
      cancelAnimationFrame(frame);
      src.style.removeProperty("visibility");
      node.close();
      unlock();
      const focus = origin.focusBack || src;
      if (focus.isConnected) focus.focus({ preventScroll: true });
    }
    function settle() {
      if (done) return;
      cancelAnimationFrame(frame);
      if (closing) {
        finish();
        latest.current();
        return;
      }
      const b = card.getBoundingClientRect();
      outline(card, b.width, b.height, 0, 1, 29);
      progress = 1;
      card.style.opacity = "1";
      button.style.opacity = "1";
      card.style.pointerEvents = "";
      node.style.setProperty("--progress", "1");
      travel.replaceChildren(edge);
      travel.hidden = true;
      fade();
    }
    const interp = (a: number, b: number, k: number) => a + (b - a) * k;
    const smooth = (t: number) => {
      t = clamp(t);
      return t * t * (3 - 2 * t);
    };
    function run(reverse: boolean) {
      cancelAnimationFrame(frame);
      if (
        reduce.matches ||
        document.documentElement.dataset.motion === "reduced" ||
        node.closest("[data-reduced=true]") ||
        document.hidden ||
        !src.isConnected
      )
        return settle();
      const start = src.getBoundingClientRect(),
        end = card.getBoundingClientRect(),
        box = node.getBoundingClientRect();
      if (!start.width || start.bottom <= 0 || start.top > innerHeight) return settle();
      const lift = Number(src.dataset.lift) || 0;
      const rect = pane.getBoundingClientRect();
      const ghosts: {
        ghost: HTMLSpanElement;
        isName: boolean;
        x: number;
        y: number;
        height: number;
        tx: number;
        ty: number;
        scale: number;
        visible: boolean;
        low: boolean;
      }[] = [];
      travel.hidden = false;
      travel.replaceChildren(edge);
      for (const quote of src.querySelectorAll<HTMLElement>("[data-key]")) {
        const row = Array.from(card.querySelectorAll<HTMLElement>("[data-rowkey]")).find(
          (r) => r.dataset.rowkey === quote.dataset.key,
        );
        const targets = ["b", "strong", ":scope > div:last-child > small"];
        const low = quote.classList.contains("low");
        Array.from(quote.children).forEach((from, i) => {
          const to = row?.querySelector(targets[i]);
          const a = from.getBoundingClientRect(),
            z = to?.getBoundingClientRect();
          const st = getComputedStyle(from),
            ghost = document.createElement("span");
          ghost.textContent = from.textContent;
          Object.assign(ghost.style, {
            color: st.color,
            fontFamily: st.fontFamily,
            fontWeight: st.fontWeight,
            fontSize: st.fontSize,
            lineHeight: st.lineHeight,
            letterSpacing: st.letterSpacing,
          });
          const visible = !!z?.width && z.top >= rect.top && z.bottom < rect.bottom - 6;
          let tx = visible ? z.left : end.left + 22 + (i ? end.width * 0.54 : 0);
          let ty = visible ? z.top : low ? rect.bottom + 18 + i * 15 : rect.top + 36 + i * 18;
          const scale = visible ? parseFloat(getComputedStyle(to!).fontSize) / parseFloat(st.fontSize) : 0.78;
          if (visible) {
            const glyphs = (el: Element) => {
              const range = document.createRange();
              range.selectNodeContents(el);
              return range.getBoundingClientRect();
            };
            const startText = glyphs(from),
              endText = glyphs(to!);
            tx = endText.left + (endText.width - startText.width * scale) / 2;
            ty = endText.top + (endText.height - startText.height * scale) / 2 - (startText.top - a.top) * scale;
          }
          travel.append(ghost);
          ghosts.push({
            ghost,
            isName: i === 0,
            x: a.left,
            y: a.top,
            height: a.height,
            tx,
            ty,
            scale,
            visible,
            low,
          });
        });
      }
      const lowerLabels = ghosts.filter((g) => g.low);
      src.style.setProperty("visibility", "hidden");
      card.style.pointerEvents = "none";
      const fromP = reverse ? progress : 0;
      const duration = reverse ? Math.max(75, 335 * fromP) : 480;
      let time: number | undefined;
      function draw(now: number) {
        if (time == null) time = now;
        const t = clamp((now - time) / duration);
        const p = reverse ? fromP * (1 - t) : t;
        progress = p;
        const pull = Math.sin(Math.PI * smooth(p / 0.76));
        const k = 1 - Math.pow(1 - smooth(p / 0.82), 1.45);
        const left = interp(start.left, end.left, k),
          top = interp(start.top, end.top, k);
        const w = interp(start.width, end.width, k),
          h = interp(start.height, end.height, k);
        const blend = 1 - smooth(p / 0.68);
        const dy = lift * blend;
        const cut = smooth((p - 0.34) / 0.42);
        const show = smooth((p - 0.715) / 0.093);
        Object.assign(travel.style, {
          left: left - box.left + "px",
          top: top - box.top + "px",
          width: w + "px",
          height: h + "px",
          opacity: 1 - smooth((p - 0.71) / 0.25),
        });

        outline(travel, w, h, dy, cut, 28 + k, 3 * pull * pull);
        if (p > 0.54) outline(card, end.width, end.height, 0, cut, 29);
        card.style.opacity = String(show);
        button.style.opacity = String(smooth((p - 0.67) / 0.31));
        node.style.setProperty("--progress", String(k));
        // Keep the left quote together as it crosses the moving lower shoulder.
        const lag = smooth(p / 0.755);
        let offset = 0;
        for (const g of lowerLabels) {
          const bottom = interp(g.y, g.ty, lag) - top + pull * 2 + g.height * interp(1, g.scale, lag);
          offset = Math.max(offset, bottom + 12 - (h - dy));
        }
        offset *= smooth((p - 0.12) / 0.19) * (1 - smooth((p - 0.58) / 0.2));
        for (const { ghost, isName, x, y, tx, ty, scale, visible, low } of ghosts) {
          const j = low ? lag : 1 - Math.pow(1 - smooth(p / 0.755), 1.45);
          const py = interp(y, ty, j) - top + (low ? pull * 2 - offset : -pull * 2);
          let px = interp(x, tx, j) - left + (low ? 1 : -1) * pull * 2;
          if (isName && !low && dy > 0 && py < dy + 12)
            px = Math.max(px, w / 2 + 0.55 * dy * (1 - smooth((py - 8) / dy)));
          ghost.style.transform = "translate3d(" + px + "px," + py + "px,0) scale(" + interp(1, scale, j) + ")";
          ghost.style.opacity = String(1 - smooth((p - (visible ? 0.68 : 0.38)) / (visible ? 0.175 : 0.23)));
        }
        if (t === 1) settle();
        else frame = requestAnimationFrame(draw);
      }
      draw(performance.now());
    }
    exit.current = () => {
      if (done || closing) return;
      closing = true;
      run(true);
    };
    const resize = new ResizeObserver(() => {
      if (travel.hidden && !done) settle();
    });
    resize.observe(card);
    const contentResize = new ResizeObserver(fade);
    const watchPane = () => {
      contentResize.disconnect();
      contentResize.observe(pane);
      for (const section of pane.children) contentResize.observe(section);
      fade();
    };
    const observeTabs = new MutationObserver(watchPane);
    observeTabs.observe(pane, { childList: true });
    watchPane();
    const listener = () => settle();
    pane.addEventListener("scroll", fade, { passive: true });
    window.addEventListener("resize", listener);
    reduce.addEventListener("change", listener);
    document.addEventListener("visibilitychange", listener);
    run(false);
    return () => {
      resize.disconnect();
      observeTabs.disconnect();
      contentResize.disconnect();
      pane.removeEventListener("scroll", fade);
      window.removeEventListener("resize", listener);
      reduce.removeEventListener("change", listener);
      document.removeEventListener("visibilitychange", listener);
      exit.current = null;
      finish();
      travel.remove();
    };
  }, [dialog, origin, enabled]);
  return useCallback(() => exit.current?.(), []);
}
