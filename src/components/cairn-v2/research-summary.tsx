import type { ReactNode } from "react";
import styles from "./research-summary.module.css";

export function ResearchHighlight({ label, value, note, tone }: {
  label: ReactNode;
  value: string;
  note?: ReactNode;
  tone?: "positive" | "negative";
}) {
  return <header className={styles.highlight}>
    <span>{label}</span>
    <strong data-tone={tone} style={{ fontSize: `min(38px, ${Math.min(12, 150 / value.length)}cqi)` }}>{value}</strong>
    {note && <span>{note}</span>}
  </header>;
}

export function PercentileSummary({ title, values }: {
  title: string;
  values: readonly [string, string, string];
}) {
  return <section className={styles.distribution} aria-label={title}>
    <h3>{title}</h3>
    <dl>{values.map((value, i) => <div key={i}>
      <dt>{["P10", "P50", "P90"][i]}</dt><dd>{value}</dd>
    </div>)}</dl>
  </section>;
}
