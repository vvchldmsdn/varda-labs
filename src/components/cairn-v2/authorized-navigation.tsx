"use client";

import type { ReactNode } from "react";
import {usePathname, useSearchParams} from "next/navigation";
import {domainQueryContext, domainQueryValid} from "@/lib/cairn-v2/read-service";
import {LoadingFrame} from "./beta-loading-screen";
import {BetaShell} from "./beta-shell";
import {MobileResearchTabs} from "./mobile-research-tabs";

const routes = {
  "/beta": undefined,
  "/beta/portfolio/ledger": "ledger",
  "/beta/portfolio/structure": "structure",
  "/beta/history": "history",
  "/beta/investment-lab/portfolio": "lab",
  "/beta/investment-lab": "lab",
  "/beta/simulation": "simulation",
  "/beta/analysis": "analysis",
  "/beta/plans": "plans",
  "/beta/etfs": "etfs",
} as const;

// Only mounted below the session boundary. No previous financial view or
// account list survives here, even if the new route is slow or cancelled.
export function PendingNavigation({children}:{children:ReactNode}) {
  const pathname = usePathname() ?? "";
  const search = useSearchParams();
  if (search?.get("mode") !== "domain" || !Object.hasOwn(routes,pathname)) return children;
  const identity = Object.fromEntries(["mode","scope","currency","fixture","account"].map(key=>{
    const values = search.getAll(key);
    return [key, values.length>1 ? values : values[0]];
  }));
  if (!domainQueryValid(identity)) return children;
  const context = domainQueryContext(search.toString());
  const workspace = routes[pathname as keyof typeof routes];
  return <BetaShell pending context={context} workspace={workspace} setContext={()=>{}}>
    {(workspace==="lab"||workspace==="simulation") && <MobileResearchTabs pending context={context}
      screen={workspace==="simulation"?"future":pathname.endsWith("/portfolio")?"allocation":"past"}/>}
    {children}
  </BetaShell>;
}

function wrapNavigation(children:ReactNode) {
  return <PendingNavigation>{children}</PendingNavigation>;
}

export function AuthorizedNavigation({children}:{children:ReactNode}) {
  return <LoadingFrame.Provider value={wrapNavigation}>{children}</LoadingFrame.Provider>;
}
