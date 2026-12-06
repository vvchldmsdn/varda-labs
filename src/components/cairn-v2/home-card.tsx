"use client";

import type { MouseEvent, ReactNode } from "react";
import { CardHeader } from "./ui/molecules";
import { IconButton } from "./ui/atoms";
import { cardTitles, cardEnglishTitles, type CardKind } from "./card-definition";
import { useI18n } from "@/components/i18n/locale-provider";
import styles from "./beta.module.css";

/** The common home card owns heading, expansion, and keyboard target geometry. */
export function HomeCard({
  kind,
  className,
  children,
  controls,
  expandText,
  onOpen,
  minimal = false,
}: {
  kind: CardKind;
  className?: string;
  children: ReactNode;
  controls?: ReactNode;
  expandText?: string;
  onOpen: (kind: CardKind, trigger: HTMLElement) => void;
  minimal?: boolean;
}) {
  const expandOnly = kind === "contribution";
  const { t } = useI18n();
  const title = t(cardTitles[kind], cardEnglishTitles[kind]);
  const activate = (event: MouseEvent<HTMLElement>) => {
    if ((event.target as Element).closest("button,a,input,select,label,form,details,[role=button],[popover]")) return;
    const trigger = event.currentTarget.querySelector<HTMLButtonElement>("h2 button") ??
      event.currentTarget.querySelector<HTMLButtonElement>("[data-expand]");
    if (trigger) onOpen(kind, trigger);
  };
  return (
    <section
      className={`${styles.card} ${styles[kind]} ${className ?? ""}`}
      data-beta-card={kind}
      data-minimal={minimal || undefined}
      onClick={expandOnly ? undefined : activate}
    >
      <CardHeader
        className={styles.cardHeader}
        title={
          minimal ? (
            <span className={styles.visuallyHidden}>{title}</span>
          ) : expandOnly ? <span>{title}</span> : (
            <button
              type="button"
              onClick={(event) => onOpen(kind, event.currentTarget)}
            >
              {title}
            </button>
          )
        }
        actions={
          <IconButton
            id={expandOnly ? "beta-contribution" : undefined}
            label={expandText ? `${title} ${expandText}` : t(`${title} 확대`, `View ${title} details`)}
            data-expand
            onClick={(event) => onOpen(kind, event.currentTarget)}
          >
            {expandText && <span>{expandText}</span>}
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              aria-hidden="true"
            >
              <path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7" />
            </svg>
          </IconButton>
        }
      >
        {controls}
      </CardHeader>
      {children}
    </section>
  );
}
