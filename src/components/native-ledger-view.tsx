"use client";

import { AppNavigation } from "@/components/app-navigation";
import { tradeRecordHref } from "@/lib/trade-record-intent";
import { useI18n } from "@/components/i18n/locale-provider";
import { InstrumentSearch } from "@/components/onboarding/instrument-search";
import { NativeLedgerTimestamp } from "./native-ledger-timestamp";
import { NativeTradeFields } from "./native-trade-fields";
import { useNativeLedgerForm, type NativeLedgerViewProps } from "./cairn-v2/reused/native-ledger-view";

export { buildNativeLedgerMutation, resolveNativeLedgerSelection } from "./cairn-v2/reused/native-ledger-view";

/** Keep the original navigation, locale and inputs while sharing the exact
 * trade command, review and recovery lifecycle with the mobile ledger. */
export function NativeLedgerView(props: NativeLedgerViewProps) {
  const locale = useI18n();
  const signInHref = props.signInHref ?? "/auth/sign-in?returnTo=" +
    encodeURIComponent(tradeRecordHref(props.initialSelection, props.reportingCurrency ?? "KRW"));
  return useNativeLedgerForm({ ...props, signInHref, homeHref: "/" }, {
    ...locale,
    TradeFields: NativeTradeFields,
    Timestamp: NativeLedgerTimestamp,
    Search: InstrumentSearch,
    navigation: id => <AppNavigation activePath="/portfolio/manage" selectedScopeKey={id ? `account:${id}` : undefined} />,
  });
}
