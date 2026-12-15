"use client";
import { TradeExecutionFields, type TradeFieldsProps } from "@/components/native-trade-fields";
import { useI18n } from "./native-locale";
import styles from "./native-ledger-view.module.css";
export function NativeTradeFields(props: TradeFieldsProps) {
  const i18n = useI18n();
  return <TradeExecutionFields {...props} {...i18n} styles={styles} v40 />;
}
