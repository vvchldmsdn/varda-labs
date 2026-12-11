"use client";

import { createContext, useContext } from "react";
import type { TradeRecordHint } from "@/lib/trade-record-intent";

type OpenTrade = (trigger: HTMLElement, hint?: TradeRecordHint) => void;
export const MobileTradeEntryContext = createContext<OpenTrade | null>(null);
export const useMobileTradeEntry = () => useContext(MobileTradeEntryContext);
