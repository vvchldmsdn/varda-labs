"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { parseContributionInput, wonFromManwon } from "@/lib/cairn-v2/planning-contract";
import type { BetaContext } from "@/lib/cairn-v2/navigation";

type Draft = { text: string; won: string | null; setText: (text: string) => void };
const AmountContext = createContext<Draft | null>(null);

export function V16InvestmentDraftProvider({
  committed,
  children,
}: {
  committed: BetaContext["cashAmountKrw"];
  children: ReactNode;
}) {
  const [draft, setDraft] = useState<{ base: typeof committed; text: string } | null>(null);
  const value = parseContributionInput(committed).amount;
  const text =
    draft && (draft.base === committed || wonFromManwon(draft.text) === committed)
      ? draft.text
      : value === null
        ? ""
        : String(value / 10000);
  return (
    <AmountContext.Provider
      value={{ text, won: wonFromManwon(text), setText: (next) => setDraft({ base: committed, text: next }) }}
    >
      {children}
    </AmountContext.Provider>
  );
}

export const useV16InvestmentDraft = () => useContext(AmountContext);
