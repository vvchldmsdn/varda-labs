"use client";

import { createContext, type RefObject } from "react";
import type { useTransientBack } from "../use-transient-back";

// Only the open desktop tool can own the Back entry underneath the scope picker.
export type DismissTool = ReturnType<typeof useTransientBack>;
export const DesktopToolNavigation = createContext<{
  dismiss: RefObject<DismissTool | null>;
  closeChild: (() => void) | null;
} | null>(null);
