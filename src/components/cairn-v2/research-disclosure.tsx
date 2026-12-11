"use client";
import { Button as CairnButton } from "@/components/cairn-ui";

import { useState, type ReactNode } from "react";
import { Maximize2, SlidersHorizontal } from "lucide-react";
import { BetaDialog, type ExpansionOrigin } from "./beta-dialog";
import { useV38Mobile } from "./use-v38-mobile";
import styles from "./mobile-research.module.css";

export function ResearchDisclosure({ title, caption, children, conditions = false, enabled = true }: {
  title: string; caption?: string; children: ReactNode; conditions?: boolean; enabled?: boolean;
}) {
  const mobile = useV38Mobile();
  const [origin, setOrigin] = useState<ExpansionOrigin | null>(null);
  if (!mobile || !enabled) return <>{children}</>;
  const Icon = conditions ? SlidersHorizontal : Maximize2;
  return <div className={styles.disclosure} data-conditions={conditions || undefined}>
    <CairnButton variant="bare" type="button" aria-haspopup="dialog" aria-expanded={!!origin}
      onClick={event => setOrigin({ trigger: event.currentTarget, rect: event.currentTarget.getBoundingClientRect() })}>
      <span>{caption && <small>{caption}</small>}<b>{title}</b></span><Icon size={17} aria-hidden="true"/>
    </CairnButton>
    {origin && <BetaDialog v16 homeMotion origin={origin} label={title} onClosed={() => setOrigin(null)}>
      <div className={styles.sheetContent} onSubmit={() => setOrigin(null)}>{children}</div>
    </BetaDialog>}
  </div>;
}
