"use client";
import { ownsTransientEntry } from "./use-transient-back";
import { domainQueryContext } from "@/lib/cairn-v2/read-service";
import { homeSearchWithDefault } from "@/lib/cairn-v2/home-read";
import { useBetaReadFreshness } from "./beta-provider";
import { useEffect, useMemo, useCallback, useOptimistic, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { betaReadHref, betaHref, normalizeBetaQuery, normalizeBetaContext, type BetaContext } from "@/lib/cairn-v2/navigation";

// The URL owns the fixture context. Layout preferences stay mounted independently.
export function useBetaContext(initialContext: BetaContext) {
  const router = useRouter();
  const freshness = useBetaReadFreshness();
  const pathname = usePathname() as "/beta/investment-lab/portfolio" | "/beta" | "/beta/history" | "/beta/portfolio/structure" | "/beta/analysis" | "/beta/simulation";
  const search = useSearchParams();
  const query = search?.toString();
  const context = useMemo(() => {
    if (query === undefined) return initialContext;
    const params = new URLSearchParams(query);
    if (!params.has("mode")) return normalizeBetaQuery(query);
    const home = pathname === "/beta" && homeSearchWithDefault(params);
    return domainQueryContext(home ? home.toString() : query);
  }, [pathname, query, initialContext]);
  const [optimisticContext, selectPendingContext] = useOptimistic(context, (_previous: BetaContext, next: BetaContext) => next);
  const [, startTransition] = useTransition();
  const href = betaHref(pathname, context);
  useEffect(() => {
    if (pathname === "/beta" && location.pathname === pathname && query !== undefined) {
      const current = new URLSearchParams(location.search);
      const home = current.toString() === query && homeSearchWithDefault(current);
      if (home) window.history.replaceState(window.history.state, "", pathname + "?" + home + location.hash);
    }
    if (context.mode !== "domain" && query !== undefined && `${pathname}?${query}` !== href) router.replace(href, { scroll: false });
  }, [context.mode, href, pathname, query, router]);
  const setContext = useCallback((requested: BetaContext, options?: { replace?: boolean; simulationDraft?: string; previewOrders?: boolean; resumeContribution?: boolean }) => {
    const next = requested.scope !== context.scope
      ? { ...requested, excludeSell: undefined, pnl: undefined, minBuyPct: undefined }
      : requested;
    startTransition(() => {
      if (next.mode === "domain") selectPendingContext(next);
      const destination = betaHref(pathname, next.mode === "domain" ? next : normalizeBetaContext(next));
      const pendingEpoch = next.mode === "domain" ? freshness?.store.pendingEpoch() : null;
      const draft = options?.simulationDraft;
      const withDraft = draft && pathname === "/beta/simulation" && next.scope === context.scope
        ? destination + "&_simDraft=" + encodeURIComponent(draft) : destination;
      const preview = options?.previewOrders && pathname === "/beta" && next.mode==="domain" && next.scope===context.scope;
      const fragment = preview && options?.resumeContribution ? "#beta-contribution" : "";
      const href = betaReadHref(preview ? withDraft+"&previewOrders=1"+fragment : withDraft, pendingEpoch);
      if (options?.replace || ownsTransientEntry()) router.replace(href, { scroll: false });
      else router.push(href, { scroll: false });
    });
  }, [pathname, router, selectPendingContext, freshness, context.scope]);
  return [optimisticContext, setContext] as const;
}
