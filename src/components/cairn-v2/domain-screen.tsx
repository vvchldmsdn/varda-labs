"use client";

import { Suspense, use, useMemo, useLayoutEffect, useSyncExternalStore, type ReactElement } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import type { PreviousScreen, RequestTicket, Visit } from "@/lib/cairn-v2/visit-memory";
import { BetaLoadingScreen } from "./beta-loading-screen";
import { BetaVisitPreview, useBetaReadFreshness } from "./beta-provider";
import { VisitContext } from "./visit-context";
import css from "./beta-loading-screen.module.css";

type Props = {
  visit: Visit | null;
  result: Promise<{ screen: ReactElement; previous: PreviousScreen | null }>;
};

function Latest({visit, result, ticket}: Props & {ticket?:RequestTicket}) {
  const {screen, previous} = use(result);
  const store = useBetaReadFreshness()?.store;
  const { locale } = useI18n();
  const active = useMemo(() => visit && {...visit, ticket}, [visit,ticket]);
  // Keep current UI choices stable after a blur. Expired tickets already
  // prevent both reading and writing slots, including on a delayed response.
  const allowed = store &&
    (!previous || !store.blocked(previous.readReceipt, previous.readEpoch));
  useLayoutEffect(() => {
    if (allowed && ticket?.generation === store.visits.generation()) store.visits.remember(active, locale, previous);
  }, [store, active, locale, previous, allowed, ticket]);
  return <VisitContext.Provider value={allowed && previous && active && previous.readReceipt && previous.displayBinding === active.binding && (previous.serviceDate === undefined || previous.serviceDate === active.serviceDate) ? active : null}>{screen}</VisitContext.Provider>;
}

// List links carry their root anchor, unlike editor and detail deep links.
const listAnchors: Partial<Record<Visit["page"], string>> = {
  "/beta/portfolio/accounts":"#account-summary",
  "/beta/portfolio/holdings":"#stored-holdings",
  "/beta/etfs":"#etf-reference",
  "/beta/history/events":"#date-events",
  "/beta/history/snapshots":"#stored-valuations",
  "/beta/history/position-snapshots":"#stored-valuations",
};
const noVisit = () => null;
const noSubscription = () => () => {};
function Previous({visit}: Omit<Props, "result">) {
  const { locale, t } = useI18n();
  const store = useBetaReadFreshness()?.store;
  const read = useSyncExternalStore(store?.visits.subscribe ?? noSubscription, () =>
    visit && store && (!window.location.hash || window.location.hash === listAnchors[visit.page] || window.location.hash.startsWith("#tool-"))
      ? store.visits.previous(visit, locale) : null, noVisit);
  if (!read || store?.blocked(read.readReceipt, read.readEpoch)) return <BetaLoadingScreen/>;
  return <BetaVisitPreview>
    <div className={css.progress} aria-hidden="true" />
    <div className={css.previous} role="status">{t("이전 조회 결과 · 갱신 중", "Previous results · Updating")}</div>
    <VisitContext.Provider value={visit}>{read.content}</VisitContext.Provider>
  </BetaVisitPreview>;
}

export function DomainScreen(props: Props) {
  const ticket = useBetaReadFreshness()?.store.visits.ticket(props.result);
  return <Suspense fallback={<Previous visit={props.visit}/>}>
    <Latest {...props} ticket={ticket}/>
  </Suspense>;
}
