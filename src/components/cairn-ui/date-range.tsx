"use client";

import { useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Button, Input } from "./forms";
import styles from "./date-range.module.css";

type Range = { start: string; end: string };
type Side = keyof Range;
type Drag = { id: number; side: Side; origin: number; step: number };

/** Dates are distinct, ascending observations, so a step can never select a missing day. */
export function DateRange({ dates, value, presets, disabled, onChange, locale = "ko", compact, actions }: {
  compact?: boolean;
  actions?: ReactNode;
  locale?: "ko" | "en";
  dates: readonly string[];
  value: Range;
  presets: readonly (Range & { label: string; title?: string })[];
  disabled?: boolean;
  onChange: (value: Range) => void;
}) {
  const t = (ko: string, en: string) => locale === "en" ? en : ko;
  const drag = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<Range | null>(null);
  const shown = preview ?? value;
  const start = dates.indexOf(shown.start);
  const end = dates.indexOf(shown.end);
  if (dates.length < 2) return null;

  // Reserve one hit target between thumb centres, even for adjacent dates.
  const steps = dates.length - 2;
  const percent = (index: number) => (steps ? 100 * index / steps : 0) + "%";
  const position = {
    start: percent(start),
    end: steps ? `calc(${percent(end - 1)} + var(--hit))` : "calc(100% + var(--hit))",
  };
  function move(side: Side, index: number) {
    return side === "start"
      ? { start: dates[Math.max(0, Math.min(end - 1, index))], end: shown.end }
      : { start: shown.start, end: dates[Math.max(start + 1, Math.min(dates.length - 1, index))] };
  }
  function seek(event: PointerEvent<HTMLDivElement>, commit = false) {
    const active = drag.current;
    if (active?.id !== event.pointerId) return;
    const next = move(active.side, Math.round((event.clientX - active.origin) / active.step));
    if (!commit) return setPreview(next);
    drag.current = null;
    setPreview(null);
    // A navigation draft can update browser history. Commit only once per gesture.
    if (next.start !== value.start || next.end !== value.end) onChange(next);
  }
  function begin(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || disabled || !steps || drag.current) return;
    const node = event.currentTarget;
    const [left, right] = node.querySelectorAll("input");
    const hit = left.getBoundingClientRect().width;
    const bounds = node.getBoundingClientRect();
    const step = (bounds.width - hit * 2) / steps;
    if (step <= 0) return;
    const base = bounds.left + hit / 2;
    const a = base + start * step;
    const b = base + hit + (end - 1) * step;
    const first = event.clientX < (a + b) / 2;
    const delta = event.clientX - (first ? a : b);
    const origin = base + (first ? 0 : hit - step) + (Math.abs(delta) <= hit / 2 ? delta : 0);
    // Keep focus on the thumb for arrow keys and Escape. touch-action still permits pan-y.
    event.preventDefault();
    node.setPointerCapture(event.pointerId);
    (first ? left : right).focus({ preventScroll: true });
    drag.current = { id: event.pointerId, side: first ? "start" : "end", origin, step };
    seek(event);
  }
  function cancel(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    setPreview(null);
  }
  return <div className={styles.range} data-compact={compact || undefined} role="group" aria-label={t("기간 조절", "Adjust dates")}
    onKeyDown={event => {
      const active = drag.current;
      if (!active || event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      drag.current = null;
      setPreview(null);
    }}>
    {start >= 0 && end > start && <>
      <div className={styles.labels}>
        <span>{!compact && t("시작일", "Start")}<b>{shown.start.replaceAll("-", ".")}</b></span>
        {compact && <span>{t("비교 기간", "Period")}</span>}
        <span>{!compact && t("종료일", "End")}<b>{shown.end.replaceAll("-", ".")}</b></span>
      </div>
      <div className={styles.track} onPointerDown={begin} onPointerMove={event => seek(event)}
        onPointerUp={event => seek(event, true)} onPointerCancel={cancel} onLostPointerCapture={cancel}>
        <div className={styles.scale}>
          <div className={styles.fill} style={{ left: position.start, width: `calc(${position.end} - ${position.start})` }} />
          {(["start", "end"] as const).map(side =>
            <span key={side} data-period-thumb="" className={styles.thumb} style={{ left: position[side] }}>
              <Input type="range" min={side === "start" ? 0 : start + 1} max={side === "start" ? end - 1 : dates.length - 1}
                value={side === "start" ? start : end} disabled={disabled || !steps}
                aria-label={side === "start" ? t("시작일 조절", "Adjust start date") : t("종료일 조절", "Adjust end date")}
                aria-valuetext={shown[side]} onChange={event => onChange(move(side, event.target.valueAsNumber))} />
            </span>)}
        </div>
      </div>
      {!compact && <div className={styles.limits}><span>{dates[0]}</span><span>{dates.at(-1)}</span></div>}
    </>}
    <div className={styles.presets}>
      {presets.map(({ start, end, label, title }) => <Button key={label} type="button" variant="bare" title={title}
        disabled={disabled} aria-pressed={shown.start === start && shown.end === end}
        onClick={() => onChange({ start, end })}>{label}</Button>)}
      {actions}
    </div>
  </div>;
}
