"use client";

import { Field, Input } from "@/components/cairn-ui/forms";
import type { NativeTradeEvidence } from "@/lib/native-portfolio-ledger";

export function TradePhotoEvidence({ row, change, t, disabled }: {
  row: NativeTradeEvidence & { currency: string; side: "buy" | "sell" };
  change: (patch: NativeTradeEvidence) => void;
  t: (ko: string, en: string) => string;
  disabled?: boolean;
}) {
  return <>
    {(row.currency === "USD" || row.executionGrossKrw !== undefined) && <Field label={t("원화 체결대금 · 비용 제외 (선택)", "Gross execution in KRW (optional)")}>
      <Input disabled={disabled} inputMode="decimal" maxLength={30} value={row.executionGrossKrw ?? ""} onChange={e => change({ executionGrossKrw: e.target.value })} />
    </Field>}
    {row.currency === "USD" && <Field label={t("실제 적용환율 · 원/달러 (선택)", "Actual FX in KRW/USD (optional)")}>
      <Input disabled={disabled} inputMode="decimal" maxLength={30} value={row.reportedFxRate ?? ""} onChange={e => change({ reportedFxRate: e.target.value })} />
    </Field>}
    <Field label={row.side === "buy" ? t("순출금액 · 원 (선택)", "Net debit in KRW (optional)") : t("순입금액 · 원 (선택)", "Net credit in KRW (optional)")}>
      <Input disabled={disabled} inputMode="numeric" maxLength={30} value={row.netSettlementKrw ?? ""} onChange={e => change({ netSettlementKrw: e.target.value })} />
    </Field>
  </>;
}
