"use client";

import { createContext, useContext } from "react";
import type { TradeRecordHint } from "@/lib/trade-record-intent";
import type { BackStepRef } from "./use-transient-back";

type OpenTrade = (trigger: HTMLElement, hint?: TradeRecordHint) => void;
export const MobileTradeEntryContext = createContext<OpenTrade | null>(null);
export const InvestmentTradeBack = createContext<BackStepRef | undefined>(undefined);
export const useMobileTradeEntry = () => useContext(MobileTradeEntryContext);
