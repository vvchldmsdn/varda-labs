"use client";

import { useV42 } from "./v42/mobile";
import { Corner } from "./v42/tension-effects";
import { useLayoutEffect, useRef, useState } from "react";

import { DismissButton } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import type { ExpansionOrigin } from "./beta-dialog";
import { ContributionDetail } from "./planning-details";
import type { ComponentProps } from "react";
import type { BackStepRef } from "./use-transient-back";
import { useMobileCardFlight } from "./use-mobile-card-flight";
import css from "./v38-movement-journey.module.css";
import s from "./v38-investment-sheet.module.css";

type Props = ComponentProps<typeof ContributionDetail> & {origin: ExpansionOrigin; backStepRef: BackStepRef; onClosed: () => void; calculateOnOpen?: boolean};

export function MobileInvestmentSheet({origin, onClosed, calculateOnOpen, backStepRef, ...detail}: Props) {
  const tension=useV42();
  const dialog = useRef<HTMLDialogElement>(null);
  const { t } = useI18n();
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const fit = () => {
      if (Math.abs(viewport.scale - 1) > .05) return;
      dialog.current?.style.setProperty("--vh", Math.round(viewport.height) + "px");
      dialog.current?.style.setProperty("--keyboard-top", Math.round(viewport.offsetTop) + "px");
      dialog.current?.toggleAttribute("data-compact-height", viewport.height < 340);
      dialog.current?.toggleAttribute("data-tiny-height", viewport.height < 212);
    };
    fit();
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    return () => {viewport.removeEventListener("resize", fit); viewport.removeEventListener("scroll", fit);};
  }, []);
  const close = useMobileCardFlight({dialog, origin, ready:footer!==null, onClosed});
  function goBack() {
    if (backStepRef.current) backStepRef.current();
    else close();
  }
  return <dialog data-invest54={tension || undefined} data-cairn-window="" ref={dialog} className={css.investDialog+" "+s.sheet} aria-label={t("추가 투자", "Additional investment")}
    onClick={event=>{if(tension && event.target===event.currentTarget)goBack();}}
    onCancel={event => {event.preventDefault(); goBack();}}>
    {tension && <Corner label={t("이전 화면으로 돌아가기","Back to previous screen")} action={goBack}/>}
    <section className={css.card} data-flight-card data-beta-panel>
      <header className={css.header}>
        {!tension && <DismissButton back data-dialog-close onClick={goBack} label={t("이전 화면으로 돌아가기","Back to previous screen")}/>}
        <h2>{t("추가 투자", "Additional investment")}</h2>
        {detail.context.mode !== "domain" ? <span>{t("예시","Demo")}</span> : tension && <span data-invest-scope>{detail.view.scopeLabel}</span>}
      </header>
      <div className={css.investContent} data-beta-panel-scroll>
        {!tension && <p className={css.scope}>
          <span className={s.settingsCaption}>{t("금액 설정", "Amount settings")}</span>
          <span className={s.resultCaption}>{t("계산 결과", "Calculation result")}</span>
          {detail.context.mode === "domain" && " · " + detail.view.scopeLabel}
        </p>}
        <ContributionDetail {...detail} v16 mobileSheet={{footer,calculateOnOpen,backStepRef}}/>
      </div>
      <footer className={s.footer} ref={setFooter}/>
    </section>
  </dialog>;
}
