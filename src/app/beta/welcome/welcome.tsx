"use client";

import { useLayoutEffect, type ReactNode } from "react";
import { ChevronRight, Moon, Sun, X } from "lucide-react";
import { Button } from "@/components/cairn-ui";
import { BetaNavigationLink as Link } from "@/components/cairn-v2/beta-navigation-link";
import { useBetaReadFreshness } from "@/components/cairn-v2/beta-provider";
import { markSettingsEditor, ProfileReturn } from "@/components/cairn-v2/profile-return";
import { useHomeTheme } from "@/components/cairn-v2/use-home-theme";
import { useI18n } from "@/components/i18n/locale-provider";
import { betaHref, betaReadHref, type BetaContext } from "@/lib/cairn-v2/navigation";
import { onboardingHref } from "@/lib/cairn-v2/onboarding-contract";
import mobile from "@/components/cairn-v2/mobile-workspace.module.css";
import styles from "../profile/profile.module.css";

export function BetaWelcome({context, fromProfile, receipt, epoch, accounts, children}: {
  context: BetaContext;
  fromProfile: boolean;
  receipt?: string;
  epoch?: string;
  accounts?: {name:string; scope:string}[] | null;
  children?: ReactNode;
}) {
  const {t} = useI18n();
  const {dark,toggle} = useHomeTheme();
  const freshness = useBetaReadFreshness();
  const observed = freshness?.observed;
  useLayoutEffect(() => { observed?.(receipt,epoch); },[observed,receipt,epoch]);
  const generation = freshness?.store.pendingEpoch();
  const blocked = context.mode === "domain" && freshness?.store.blocked(receipt,epoch);
  const home = betaReadHref(betaHref("/beta",context),generation);
  const fallback = fromProfile ? "/beta/profile?" + new URLSearchParams({
    mode:"domain",scope:context.scope,currency:context.currency,...(generation ? {_betaRead:generation} : {}),
  }) : home;
  const description = blocked ? t("계좌를 확인하고 있어요.","Checking your accounts.")
    : accounts === undefined ? t("예시 공간에서 자산 관리 방법을 살펴보세요.","Explore the demo portfolio.")
    : accounts === null ? t("계좌를 불러오지 못했어요. 로그인 상태를 확인하고 다시 시도해 주세요.","Check your sign-in and try loading accounts again.")
    : accounts.length ? t("잔고를 등록할 계좌를 선택해 주세요.","Choose an account to add holdings.")
    : t("첫 계좌를 만들어 보세요. 계좌번호나 금융기관 비밀번호는 필요 없어요.","Create your first account. No account number or bank password is needed.");
  return <main className={`${mobile.palette} ${styles.page}`} data-cairn-mobile-form data-dark={dark}
    data-beta-root="" data-read-mode={context.mode ?? "demo"}>
    <div className={styles.card}>
      <div className={styles.intro}>
        <header>
          <Button variant="bare" type="button" className={styles.welcomeTheme} onClick={toggle}
            aria-label={dark ? t("라이트 모드로 전환","Switch to light mode") : t("다크 모드로 전환","Switch to dark mode")}>
            {dark ? <Sun size={19} aria-hidden="true"/> : <Moon size={19} aria-hidden="true"/>}
          </Button>
          <ProfileReturn page="welcome" fallback={fallback} label={t("시작 안내 닫기","Close introduction")}><X aria-hidden="true" size={21}/></ProfileReturn>
        </header>
        <div className={styles.heading}><div>
          <h1>{t("시작 안내","Getting started")}</h1><p>{description}</p>
        </div><span className={styles.mark} aria-hidden="true"><i/><i/><i/></span></div>
      </div>
      {blocked && <Button type="button" variant="bare" className={styles.row} onClick={()=>location.reload()}>{t("다시 불러오기","Reload")}</Button>}
      {!blocked && accounts === null && <a href={"/beta/welcome?"+new URLSearchParams({mode:"domain",currency:context.currency,...(fromProfile ? {from:"profile"} : {})})} className={styles.row}>{t("전체 계좌 다시 불러오기","Reload all accounts")}</a>}
      {!blocked && accounts && accounts.length > 0 && <section>
        <h2>{t("내 계좌","My accounts")}</h2>
        {accounts.map(({name,scope}) => <Link className={styles.row} key={scope} prefetch={false}
          onNavigate={()=>markSettingsEditor(onboardingHref({...context,scope},generation))} href={onboardingHref({...context,scope},generation)}><span>{name}<small>{t("잔고 등록하기","Add holdings")}</small></span><ChevronRight aria-hidden="true" size={17}/></Link>)}
      </section>}
      {!blocked && children && <section className={styles.firstAccount}>{children}</section>}
      <section>
        <Link className={styles.row} prefetch={false} href={home}>{t("홈에서 보기","Go to home")}<ChevronRight aria-hidden="true" size={17}/></Link>
        <Link className={styles.row} prefetch={false} href="/portfolio/onboarding?step=quick">{t("간편 포트폴리오로 시작","Start a quick portfolio")}<ChevronRight aria-hidden="true" size={17}/></Link>
      </section>
    </div>
  </main>;
}
