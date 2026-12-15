import type { ComponentProps, ReactNode } from "react";
import styles from "./atoms.module.css";
import { ChevronLeft, X } from "lucide-react";
import { Button } from "./forms";

export function DismissButton({ label, back = false, mobileBackClass, ...props }: Omit<ComponentProps<"button">,"aria-label"|"children"> & {label:string;back?:boolean;mobileBackClass?:string}) {
  const Glyph = back ? ChevronLeft : X;
  return <Button {...props} type="button" variant="bare" aria-label={label}
    data-cairn-dismiss={back ? "back" : "close"}>
    <Glyph size={back ? 23 : 20} strokeWidth={1.65} aria-hidden="true"/>
    {!back && mobileBackClass && <ChevronLeft className={mobileBackClass} size={21} strokeWidth={1.65} aria-hidden="true"/>}
  </Button>;
}

export function LoadingStatus({children, className}: {children:ReactNode;className?:string}) {
  return <span className={className} role="status" data-cairn-loading="">{children}</span>;
}

export type MetricTone = "neutral" | "positive" | "negative" | "muted";

export function IconButton({
  label, children, className, type = "button", ...props
}: Omit<ComponentProps<"button">, "aria-label"> & { label: string; children: ReactNode }) {
  return <button {...props} type={type} aria-label={label} className={[styles.iconButton, className].filter(Boolean).join(" ")}>{children}</button>;
}

export function StatusPill({ children, tone = "neutral", className }: {
  children: ReactNode; tone?: MetricTone; className?: string;
}) {
  return <span className={[styles.statusPill, className].filter(Boolean).join(" ")} data-tone={tone}>{children}</span>;
}

export function ValueText({ children, unit, tone = "neutral", className }: {
  children: ReactNode; unit?: ReactNode; tone?: MetricTone; className?: string;
}) {
  return <span className={[styles.value, className].filter(Boolean).join(" ")} data-tone={tone}>{children}{unit && <small>{unit}</small>}</span>;
}
