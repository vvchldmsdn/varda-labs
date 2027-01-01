"use client";

import { Suspense, use, useLayoutEffect, useSyncExternalStore, type ReactElement } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import type { PreviousScreen, Visit } from "@/lib/cairn-v2/visit-memory";
import { BetaLoadingScreen } from "./beta-loading-screen";
import { BetaVisitPreview, useBetaReadFreshness } from "./beta-provider";
import css from "./beta-loading-screen.module.css";

type Props = {
  visit: Visit | null;
  result: Promise<{ screen: ReactElement; previous: PreviousScreen | null }>;
};

function Latest({visit, result}: Props) {
  const {screen, previous} = use(result);
  const store = useBetaReadFreshness()?.store;
  const { locale } = useI18n();
  useLayoutEffect(() => {
    if (store && (!previous || !store.blocked(previous.readReceipt, previous.readEpoch))) store.visits.remember(visit, locale, previous);
  }, [store, visit, locale, previous]);
  return screen;
}

const noVisit = () => null;
const noSubscription = () => () => {};
function Previous({visit}: Omit<Props, "result">) {
  const { locale, t } = useI18n();
  const store = useBetaReadFreshness()?.store;
  const read = useSyncExternalStore(store?.visits.subscribe ?? noSubscription, () =>
    visit && store && (!window.location.hash || window.location.hash.startsWith("#tool-"))
      ? store.visits.previous(visit, locale) : null, noVisit);
  if (!read || store?.blocked(read.readReceipt, read.readEpoch)) return <BetaLoadingScreen/>;
  return <BetaVisitPreview>
    <div className={css.progress} aria-hidden="true" />
    <div className={css.previous} role="status">{t("이전 조회 결과 · 갱신 중", "Previous results · Updating")}</div>
    {read.content}
  </BetaVisitPreview>;
}

export function DomainScreen(props: Props) {
  return <Suspense fallback={<Previous visit={props.visit}/>}>
    <Latest {...props}/>
  </Suspense>;
}
