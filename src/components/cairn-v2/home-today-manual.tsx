"use client";

import { useI18n } from "@/components/i18n/locale-provider";
import type { investmentDay } from "@/lib/cairn-v2/investment-day";
import { betaHref, originalHref, type BetaContext } from "@/lib/cairn-v2/navigation";
import { currentKstDate } from "@/lib/current-kst-date";
import { recoveryHref } from "@/lib/recovery-navigation";
import styles from "./home-today.module.css";

export function ManualPriceNotes({ marks, context, from = "home" }: {
  marks: ReturnType<typeof investmentDay>["manualMarks"];
  context: BetaContext;
  from?: "home" | "today" | "contributors" | "movement";
}) {
  const { t } = useI18n();
  return marks.map(mark => {
    const date = currentKstDate(new Date(mark.priceAsOf)).slice(5).replace("-", ".");
    const label = t(`${mark.name} ${date} 확인가 적용 · 추정`, `${mark.name} · ${date} confirmed price · estimated`);
    const href = mark.canEditGoldPrice && context.mode === "domain" && recoveryHref(
      originalHref("/portfolio/holdings", context) + "&action=manual-gold",
      betaHref("/beta", context) + (from === "home" ? "" : "#beta-" + from),
    );
    return href
      ? <a key={mark.holdingId} className={styles.manual} href={href}
          aria-label={label + t(" · 가격 수정", " · Edit price")}>{label}</a>
      : <span key={mark.holdingId} className={styles.manual}>{label}</span>;
  });
}
