"use client";
import { Button } from "@/components/cairn-ui";
import { useId, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { useBetaPreferences } from "./beta-provider";
import css from "./v16-drawer.module.css";

export function V16JoinedTabs<T extends string>({
  label,
  items,
  value,
  onChange,
  children,
}: {
  label: string;
  items: readonly { key: T; label: string }[];
  value: T;
  onChange: (next: T) => void;
  children: ReactNode;
}) {
  const id = useId();
  const { reduceEffects } = useBetaPreferences();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const indicator = useRef<HTMLSpanElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const previous = useRef<number | null>(null);
  const fromRect = useRef<DOMRect | null>(null);
  const outgoing = useRef<{ node: HTMLDivElement; height: number } | null>(null);
  const selected = items.findIndex((item) => item.key === value);
  function select(index: number) {
    if (index === selected) return;
    fromRect.current = indicator.current?.getBoundingClientRect() ?? null;
    if (pane.current && !reduceEffects && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const snapshot = pane.current.cloneNode(true) as HTMLDivElement;
      for (const element of [snapshot, ...snapshot.querySelectorAll("*")]) {
        for (const { name } of [...element.attributes]) {
          if (["id", "name", "for", "tabindex", "role", "autofocus"].includes(name) || name.startsWith("aria-") || name.startsWith("data-")) element.removeAttribute(name);
        }
      }
      snapshot.inert = true;
      snapshot.setAttribute("aria-hidden", "true");
      snapshot.classList.add(css.outgoing);
      outgoing.current = { node: snapshot, height: pane.current.offsetHeight };
    }
    onChange(items[index].key);
  }
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = selected;
    const from = fromRect.current ?? (last === null ? null : buttons.current[last]?.getBoundingClientRect());
    fromRect.current = null;
    const snapshot = outgoing.current;
    outgoing.current = null;
    const bar = indicator.current;
    const page = pane.current;
    if (last === null || last === selected || !from || !bar || !page || reduceEffects) return;
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (preference.matches) return;
    const to = bar.getBoundingClientRect();
    if (!to.width) return;
    const start = from.left - to.left;
    const travel = Math.abs(start);
    const sign = selected > last ? 1 : -1;
    const stretch = Math.min(72, to.width * .7, travel * .48);
    const distance = page.offsetWidth * sign;
    const arrival = -sign * 3;
    const timing = { duration: 420, easing: "linear", fill: "both" } as const;
    const prepare = "cubic-bezier(.32,0,.7,.55)";
    const glide = "cubic-bezier(.12,.84,.2,1)";
    const settle = "cubic-bezier(.2,0,.3,1)";
    const transform = (x: number, width: number) => `translateX(${x}px) scaleX(${width / to.width})`;
    const effects = [
      bar.animate([
        { transform: transform(start, from.width), offset: 0, easing: prepare },
        { transform: transform(start + (sign > 0 ? .5 : -stretch - .5), from.width + stretch), offset: .23, easing: glide },
        { transform: transform(sign * 5 - 2, to.width + 4), offset: .66, easing: settle },
        { transform: "none", offset: 1 },
      ], timing),
      page.animate([
        { transform: `translateX(${distance}px)`, easing: prepare },
        { transform: `translateX(${distance * .94}px)`, offset: .23, easing: glide },
        { transform: `translateX(${arrival}px)`, offset: .66, easing: settle },
        { transform: "none" },
      ], timing),
    ];
    const panel = page.parentElement;
    if (snapshot && panel) {
      const nextHeight = panel.offsetHeight;
      snapshot.node.style.height = snapshot.height + "px";
      panel.append(snapshot.node);
      effects.push(snapshot.node.animate([
        { transform: "none", easing: prepare },
        { transform: `translateX(${-distance * .06}px)`, offset: .23, easing: glide },
        { transform: `translateX(${-distance + arrival}px)`, offset: .66, easing: settle },
        { transform: `translateX(${-distance}px)` },
      ], timing));
      const startingHeight = snapshot.height + panel.offsetHeight - page.offsetHeight;
      if (Math.abs(startingHeight - nextHeight) > 1) effects.push(panel.animate([
        { height: startingHeight + "px", easing: prepare },
        { height: (startingHeight + (nextHeight - startingHeight) * .06) + "px", offset: .23, easing: glide },
        { height: nextHeight + "px", offset: .66 },
        { height: nextHeight + "px" },
      ], timing));
    }
    const cancel = () => {
      effects.forEach(effect => effect.cancel());
      snapshot?.node.remove();
    };
    void Promise.allSettled(effects.map(effect => effect.finished)).then(cancel);
    preference.addEventListener("change", cancel);
    return () => {
      preference.removeEventListener("change", cancel);
      cancel();
    };
  }, [selected, reduceEffects]);
  return (
    <div
      className={css.joined}
      style={{ "--tabs": items.length, "--selected": selected } as CSSProperties}
    >
      <div role="tablist" aria-label={label} className={css.tabs}>
        <span ref={indicator} className={css.selection} aria-hidden="true" />
        {items.map((item, index) => (
          <Button
            variant="bare"
            type="button"
            role="tab"
            key={item.key}
            id={id + "-tab-" + index}
            aria-selected={index === selected}
            tabIndex={index === selected ? 0 : -1}
            aria-controls={id + "-body"}
            ref={(el) => {
              buttons.current[index] = el;
            }}
            onClick={() => select(index)}
            onKeyDown={(e) => {
              let next;
              switch (e.key) {
                case "Home":
                  next = 0;
                  break;
                case "End":
                  next = items.length - 1;
                  break;
                case "ArrowRight":
                  next = (index + 1) % items.length;
                  break;
                case "ArrowLeft":
                  next = (index + items.length - 1) % items.length;
                  break;
                default:
                  return;
              }
              e.preventDefault();
              select(next);
              buttons.current[next]?.focus();
            }}
          >
            {item.label}
          </Button>
        ))}
      </div>
      <div
        className={css.tabPanel}
        id={id + "-body"}
        role="tabpanel"
        aria-labelledby={id + "-tab-" + selected}
        tabIndex={0}
      >
        <div key={value} ref={pane} className={css.enterPage} data-v16-page>
          {children}
        </div>
      </div>
    </div>
  );
}
