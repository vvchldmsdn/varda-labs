"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import type { ExpansionOrigin } from "./beta-dialog";
import { ContributionDetail } from "./planning-details";
import type { ComponentProps } from "react";
import { useMobileCardFlight } from "./use-mobile-card-flight";
import css from "./v38-movement-journey.module.css";
import s from "./v38-investment-sheet.module.css";

type Props = ComponentProps<typeof ContributionDetail> & {origin: ExpansionOrigin; onClosed: () => void; calculateOnOpen?: boolean};

export function MobileInvestmentSheet({origin, onClosed, calculateOnOpen, ...detail}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { t } = useI18n();
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  const source = origin.trigger.closest<HTMLElement>("[data-beta-card=contribution]") ?? origin.trigger;
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const fit = () => {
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
  const close = useMobileCardFlight({dialog, origin, source, kind:"investment", ready:footer!==null, onClosed});
  return <dialog ref={dialog} className={css.investDialog} aria-label={t("추가 투자", "Additional investment")} tabIndex={-1}
    onCancel={event => {event.preventDefault(); close();}} onClick={event => {if(event.target === event.currentTarget) close();}}>
    <section className={css.investCard} data-flight-card data-current="true" data-beta-panel>
      <header className={css.header}><div><h2>{t("추가 투자", "Additional investment")}</h2>
        <span><span className={s.settingsCaption}>{t("금액 설정", "Amount settings")}</span><span className={s.resultCaption}>{t("계산 결과", "Calculation result")}</span> · {detail.context.mode==="domain" ? detail.view.scopeLabel : t("예시","Demo")}</span></div>
        <Button variant="bare" type="button" data-dialog-close onClick={close} aria-label={t("추가 투자 닫기","Close investment")}><X size={17}/></Button>
      </header>
      <div className={css.investContent} data-beta-panel-scroll><ContributionDetail {...detail} v16 mobileSheet={{footer,calculateOnOpen}}/></div>
      <footer className={s.footer} ref={setFooter}/>
    </section>
  </dialog>;
}
