"use client";

import { createContext, useContext } from "react";

export type Slot = "main" | "settings" | "point" | "results";

type DockTargets = Record<Slot, HTMLElement | null> & {
  desktop: boolean;
  future: boolean;
  setInlineHost: (node: HTMLDivElement | null) => void;
};

export const DockContext = createContext<DockTargets | null>(null);

export function InlineFutureTools() {
  const dock = useContext(DockContext);
  return <div ref={dock?.setInlineHost} className="tools45" />;
}
