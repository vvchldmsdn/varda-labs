"use client";
import { Button } from "@/components/cairn-ui";
import { useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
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
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const [direction, setDirection] = useState(1);
  const selected = items.findIndex((item) => item.key === value);
  function select(index: number) {
    if (index === selected) return;
    setDirection(index > selected ? 1 : -1);
    onChange(items[index].key);
  }
  return (
    <div
      className={css.joined}
      style={{ "--tabs": items.length, "--selected": selected, "--direction": direction } as CSSProperties}
    >
      <div role="tablist" aria-label={label} className={css.tabs}>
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
        <div key={value} className={css.enterPage} data-v16-page>
          {children}
        </div>
      </div>
    </div>
  );
}
