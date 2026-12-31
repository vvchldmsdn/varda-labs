"use client";

import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  defaultContributionOrderSettings,
  projectContributionOrderPlan,
  type ContributionOrderBasis,
  type ContributionOrderOption,
  type ContributionOrderSettings,
} from "@/lib/cairn-v2/contribution-order-plan";
import { encodeFractionalPreferences, decodeFractionalPreferences } from "@/lib/cairn-v2/contribution-order-preferences";
import { buildContributionOrderResult } from "@/lib/cairn-v2/contribution-order-result";
import type { ReadyContribution } from "@/lib/cairn-v2/planning-contract";
import type { Currency } from "@/lib/money";

const OrderContext = createContext<ReturnType<typeof useOrderProjection> | null>(null);

const noOptions: readonly ContributionOrderOption[] = [];
const emptySnapshot = () => "";
const unsubscribeNothing = () => {};
const subscribeNothing = () => unsubscribeNothing;
const subscribeStorage = (notify: () => void) => {
  window.addEventListener("storage", notify);
  return () => window.removeEventListener("storage", notify);
};

function useOrderProjection(basis?: ContributionOrderBasis, storageKey?: string, options = noOptions, strategy?: ReadyContribution | null) {
  // Marks belong only to this mounted portfolio and this exact plan. They are
  // never sent to the broker, written to the ledger or used as fill evidence.
  const [marks, setMarks] = useState<{ plan: string; lines: ReadonlySet<string> } | null>(null);
  const stored = useSyncExternalStore(storageKey ? subscribeStorage : subscribeNothing, () => {
    try { return storageKey ? window.localStorage.getItem(storageKey) ?? "" : ""; } catch { return ""; }
  }, emptySnapshot);
  const restored = useMemo(() => ({...defaultContributionOrderSettings,
    rules: decodeFractionalPreferences(stored, options)}), [stored, options]);
  const [current, setCurrent] = useState<ContributionOrderSettings | null>(null);
  const settings = current ?? restored;
  function setSettings(next: ContributionOrderSettings) {
    setCurrent(next);
    if (storageKey && options.length) {
      try { window.localStorage.setItem(storageKey, encodeFractionalPreferences(next.rules, options)); }
      catch { /* Browser storage can be disabled. The current calculation still uses these terms. */ }
    }
  }
  const projection = useMemo(() => basis ? projectContributionOrderPlan(basis, settings) : null, [basis, settings]);
  const orderResult = useMemo(() => strategy ? buildContributionOrderResult(strategy, basis, projection, settings.useCashLimits) : null,
    [strategy, basis, projection, settings.useCashLimits]);
  return {settings, setSettings, projection, orderResult, marks, setMarks};
}

export function ContributionOrderProvider({basis, result, options, binding, owner, scope, currency, children}: {
  basis?: ContributionOrderBasis; result?: ReadyContribution | null; options?: readonly ContributionOrderOption[]; binding?: string;
  owner?: string; scope?: string; currency?: Currency; children: ReactNode;
}) {
  const suffix = binding && scope && currency ? JSON.stringify([binding, scope, currency]) : undefined;
  const storageKey = suffix && owner ? "cairn:order-capabilities:v2:" + owner + ":" + suffix : undefined;
  useEffect(() => {
    if (!storageKey || !suffix) return;
    // Only a matching catalog binding can identify an older preference.
    const previous = "cairn:order-capabilities:v1:" + suffix;
    try {
      const old = localStorage.getItem(previous);
      if (old === null) return;
      if (localStorage.getItem(storageKey) === null) localStorage.setItem(storageKey, old);
      localStorage.removeItem(previous);
    } catch { /* Respect storage restrictions. */ }
  }, [storageKey, suffix]);
  return <OrderContext.Provider value={useOrderProjection(basis, storageKey, options, result)}>{children}</OrderContext.Provider>;
}

export function useContributionOrderPlan(basis?: ContributionOrderBasis) {
  const shared = useContext(OrderContext);
  const local = useOrderProjection(shared ? undefined : basis);
  return shared ?? local;
}

export function useContributionOrderResult(result: ReadyContribution, basis?: ContributionOrderBasis) {
  const {orderResult, projection, settings} = useContributionOrderPlan(basis);
  return useMemo(() => orderResult ?? buildContributionOrderResult(result, basis, projection, settings.useCashLimits),
    [orderResult, result, basis, projection, settings.useCashLimits]);
}
