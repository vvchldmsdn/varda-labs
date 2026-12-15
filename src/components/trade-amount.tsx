"use client";

import { useState, type CSSProperties } from "react";
import { Button } from "@/components/cairn-ui";
import { nativeRecordNumber } from "@/lib/native-ledger-records";
import type { Currency } from "@/lib/money";
import styles from "./trade-amount.module.css";

type Translate = (ko: string, en: string) => string;

// Keep the ledger string intact for both preview and review. A very long amount
// remains selectable even when clipboard access is unavailable.
export function renderTradeAmount(value: { amount: string; currency: Currency }, t: Translate, minimumDecimals = 0) {
  const amount = nativeRecordNumber(value.amount, minimumDecimals);
  const long = amount.length >= 14;
  return <div className={styles.total}>
    <strong className={styles.amount} tabIndex={long ? 0 : undefined}
      style={{ "--trade-characters": amount.length + 4 } as CSSProperties}>
      {amount} <small>{value.currency}</small>
    </strong>
    {long && <CopyAmount key={value.amount + value.currency} amount={value.amount} t={t} />}
  </div>;
}

function CopyAmount({ amount, t }: { amount: string; t: Translate }) {
  const [result, setResult] = useState<"copied" | "blocked" | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(amount);
      setResult("copied");
    } catch {
      setResult("blocked");
    }
  }
  return <div className={styles.copy}>
    <Button type="button" size="sm" variant="ghost" onClick={copy}>{t("금액 복사", "Copy amount")}</Button>
    <span role="status">{result === "copied" ? t("숫자를 복사했어요.", "Amount copied.")
      : result === "blocked" ? t("금액을 선택해 복사해 주세요.", "Select the amount to copy it.") : ""}</span>
  </div>;
}
