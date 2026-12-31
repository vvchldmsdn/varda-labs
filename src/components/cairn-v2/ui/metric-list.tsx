import type { ReactNode } from "react";
import styles from "./metric-list.module.css";

/** One quiet surface for related values. Each row is a term, value and optional change. */
export function MetricList({ children, label }: { children: ReactNode; label?: string }) {
  return <dl className={styles.list} aria-label={label}>{children}</dl>;
}
