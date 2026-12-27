"use client";

import { Button, Field, Checkbox } from "@/components/cairn-ui";

import { useLayoutEffect, useRef, useState } from "react";
import { ChevronRight, Download, X } from "lucide-react";
import { SignOutButton } from "@/components/auth/auth-transport-controls";
import { BetaNavigationLink as Link } from "@/components/cairn-v2/beta-navigation-link";
import { useBetaReadFreshness } from "@/components/cairn-v2/beta-provider";
import { useHomeTheme } from "@/components/cairn-v2/use-home-theme";
import { markSettingsEditor, markWelcomeEntry, ProfileReturn } from "@/components/cairn-v2/profile-return";
import { useTransientBack } from "@/components/cairn-v2/use-transient-back";
import { useI18n } from "@/components/i18n/locale-provider";
import { clearMemberData, type DraftKeys } from "@/lib/cairn-v2/clear-private-data";
import { betaHref, betaReadHref, type BetaContext } from "@/lib/cairn-v2/navigation";
import { managementHref } from "@/lib/cairn-v2/account-management-contract";
import { ownedManagementHref } from "@/lib/cairn-v2/owned-management-contract";
import { onboardingHref } from "@/lib/cairn-v2/onboarding-contract";
import { targetEditorHref } from "@/lib/cairn-v2/target-editor-contract";
import type { MemberSummary } from "@/lib/auth/member-profile";
import mobile from "@/components/cairn-v2/mobile-workspace.module.css";
import styles from "./profile.module.css";

async function send(body: object) {
  return fetch("/api/profile", { method:"POST", cache:"no-store", credentials:"same-origin", redirect:"error",
    headers:{"Content-Type":"application/json"}, body:JSON.stringify(body), signal:AbortSignal.timeout(25_000) });
}

type Props = { fallbackStorage?: DraftKeys; context: BetaContext; summary: MemberSummary | null; receipt: string; epoch?: string; displayBinding?: string };

export function MemberProfile({context, fallbackStorage, summary, receipt, epoch, displayBinding}: Props) {
  const keys = summary?.storage ?? fallbackStorage;
  const storage = keys ? { ...keys, display: displayBinding } : undefined;
  const {t, locale} = useI18n();
  const {dark,toggle} = useHomeTheme();
  const freshness = useBetaReadFreshness();
  const observed = freshness?.observed;
  useLayoutEffect(() => { observed?.(receipt,epoch,displayBinding); },[observed,receipt,epoch,displayBinding]);
  const generation = freshness?.store.pendingEpoch();
  const blocked = context.mode === "domain" && freshness?.store.blocked(receipt,epoch);
  const [open,setOpen] = useState(false);
  const [consent,setConsent] = useState(false);
  const [busy,setBusy] = useState<"delete"|"export"|null>(null);
  const [error,setError] = useState("");
  const [download,setDownload] = useState("");
  const [done,setDone] = useState<"deleted"|"local_pending"|null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const lock = useRef(false);
  const previous = useRef("");
  const close = () => {
    if (lock.current) return false;
    dialog.current?.close();
    setOpen(false);
    setConsent(false);
    setError("");
    trigger.current?.focus({preventScroll:true});
    return true;
  };
  const dismiss = useTransientBack(open && !blocked,close);
  const cancel = () => { if (!lock.current && !dismiss()) close(); };
  useLayoutEffect(() => {
    if (!open || blocked) return;
    const element = dialog.current;
    element?.showModal();
    const overflow = document.body.style.overflow;
    document.body.style.overflow="hidden";
    return () => { element?.close(); document.body.style.overflow=overflow; };
  },[open,blocked]);

  async function saveFile() {
    if (!summary || lock.current) return;
    lock.current = true; setBusy("export"); setDownload("");
    try {
      const response = await send({ action:"export", binding:summary.binding });
      if (!response.ok || !response.headers.get("content-disposition")?.startsWith("attachment")) throw Error();
      const file = await response.blob();
      if (!file.size) throw Error();
      const url = URL.createObjectURL(file);
      const a = document.createElement("a");
      a.href=url; a.download="cairn-records.json"; document.body.appendChild(a);
      a.click(); a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url),30_000);
      setDownload(t("파일을 준비했어요. 브라우저의 다운로드를 확인하세요.","File ready. Check your browser’s downloads."));
    } catch { setDownload(t("파일을 준비하지 못했어요. 로그인 상태를 확인하고 다시 시도하세요.","File unavailable. Check your sign-in and try again.")); }
    finally { lock.current=false; setBusy(null); }
  }

  async function completed() {
    if (!summary) return;
    const cleaned = await clearMemberData({ ...summary.storage, display: displayBinding });
    dialog.current?.close();
    setDone(cleaned ? "deleted" : "local_pending");
    setOpen(false);
  }

  async function remove() {
    if (!summary || !consent || lock.current) return;
    lock.current = true; setBusy("delete"); setError("");
    try {
      if (previous.current) {
        const check = await send({action:"status",receipt:previous.current});
        if (check.ok && (await check.json()).status === "deleted") return completed();
      } else {
        previous.current = Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,"0")).join("");
      }
      const response = await send({action:"delete",binding:summary.binding,confirm:true,receipt:previous.current});
      const result = await response.json();
      if (response.ok && result.status === "deleted") return completed();
      setError(result.status ?? "unknown");
    } catch { setError("unknown"); }
    finally { lock.current=false; setBusy(null); }
  }

  if (blocked && !done) return <main className={`${mobile.palette} ${styles.page}`} data-dark={dark} data-beta-root="" data-read-mode="domain">
    <div className={styles.card}>
      <p role="status">{t("계정 정보를 확인하고 있어요.","Checking your account.")}</p>
      <Button variant="bare" type="button" className={styles.row} onClick={()=>location.reload()}>{t("다시 불러오기","Reload")}</Button>
    </div>
  </main>;
  const home = betaReadHref(betaHref("/beta",context),generation);
  const row = (href:string,label:string,detail?:string) =>
    <Link className={styles.row} href={href} prefetch={false} onNavigate={()=>markSettingsEditor(href)}><span>{label}{detail && <small>{detail}</small>}</span><ChevronRight size={17} aria-hidden="true"/></Link>;
  const note = busy==="export" ? t("파일을 준비하는 중이에요…","Preparing your file…") : download;
  const stats = <dl className={styles.stats}>
    <div><dt>{t("보유 종목","Holdings")}</dt><dd>{summary ? <>{summary.holdings.toLocaleString(locale)}<small>{t("종목","positions")}</small></> : "—"}</dd></div>
    <div><dt>{t("거래 기록","Trade records")}</dt><dd>{summary ? <>{summary.trades.toLocaleString(locale)}<small>{t("건","records")}</small></> : "—"}</dd></div>
  </dl>;
  const messages: Record<string,string> = {
    reauthenticate:t("보안을 위해 다시 로그인한 뒤 5분 안에 이 화면에서 탈퇴를 진행해 주세요.","Sign out and sign in again, then return here within five minutes."),
    account_changed:t("로그인 상태가 변경됐어요. 새로고침한 뒤 계정을 확인하세요.","Your session changed. Reload and verify your account."),
    busy:t("다른 저장 작업이 진행 중일 수 있어요. 잠시 후 다시 시도하세요.","Another save may be in progress. Try again shortly."),
    unavailable:t("서버에서 인증 계정과 기록을 함께 지울 수 없어 처리를 중단했어요.","The server could not remove the login and records together. The request was stopped."),
    linked_accounts:t("여러 로그인 연결이 있어 자동 탈퇴가 보류됐어요. 연결 상태를 확인해야 합니다.","Multiple sign-in identities need review before deletion."),
    unknown:t("완료 여부를 확인하지 못했어요. 다시 시도하면 먼저 처리 결과를 확인해요.","Completion is unconfirmed. Retrying checks the previous request first."),
  };

  return <main className={`${mobile.palette} ${styles.page}`} data-cairn-mobile-form data-dark={dark} data-beta-root="" data-read-mode={context.mode ?? "demo"}>
    <div className={styles.card}>
      {done ? <section role="status">
        <h1>{t("서버 계정을 삭제했어요","Your account has been deleted")}</h1>
        {done==="local_pending" && <p>{t("이 기기의 초안을 모두 정리하지 못했어요. 브라우저에서 이 사이트의 저장 데이터를 확인해 주세요.","Some local drafts could not be cleared. Check this site’s storage in your browser.")}</p>}
        <a className={styles.row} href="/auth/sign-in">{t("로그인 화면으로","Go to sign in")}</a>
      </section> : <>
        <div className={styles.intro}>
          <header><span>cairn labs</span><ProfileReturn page="profile" fallback={home} label={t("계정 및 설정 닫기","Close account and settings")}><X aria-hidden="true" size={21}/></ProfileReturn></header>
          <div className={styles.heading}><div>
            <h1>{t("계정 및 설정","Account and settings")}</h1>
            <p><strong className={styles.context}>{t("내 공간","My portfolio")}</strong>{summary ? t("내 모든 계좌의 투자 기록","Records across all my accounts") : t("개인 기록을 확인할 수 없어요.","Your records are unavailable.")}</p>
          </div><span className={styles.mark} aria-hidden="true"><i/><i/><i/></span></div>
        </div>
        {stats}
        {!summary && <Button variant="bare" className={styles.row} type="button" onClick={()=>location.reload()}>{t("다시 불러오기","Reload")}</Button>}
        <section><h2>{t("내 자산","My assets")}</h2>
          {row(onboardingHref(context,generation),t("초기 자산 등록","Add initial holdings"),t("사진 또는 직접 입력","From a photo or by hand"))}
          {row(ownedManagementHref("holdings",context,generation),t("보유 자산 확인·수정","Review and edit holdings"))}
          {row(managementHref(context,generation),t("계좌 관리","Manage accounts"))}
          {row(targetEditorHref(context,generation),t("목표 비중 설정","Set target weights"))}
          <Link className={styles.row} prefetch={false} onNavigate={markWelcomeEntry}
            href={"/beta/welcome?"+new URLSearchParams({mode:"domain",scope:context.scope,currency:context.currency,from:"profile",...(generation ? {_betaRead:generation} : {})})}>
            <span>{t("시작 안내 다시 보기","Revisit the introduction")}</span><ChevronRight size={17} aria-hidden="true"/>
          </Link>
        </section>
        <section><h2>{t("화면","Display")}</h2>
          <Button variant="bare" type="button" className={styles.row} role="switch" aria-label={t("다크 모드","Dark mode")} aria-checked={dark} onClick={toggle}>
            {t("화면 테마","Theme")}<span className={styles.mode}>{dark?t("다크","Dark"):t("라이트","Light")}<i/></span>
          </Button>
          {row(home,t("내 공간으로 이동","My portfolio"))}
          {row("/demo/home",t("예시 공간 둘러보기","Explore the demo"))}
        </section>
        <section><h2>{t("기록 관리","Records")}</h2>
          <Button variant="bare" type="button" className={styles.row} disabled={!summary||!!busy} onClick={saveFile}><span>{t("내 기록 내보내기","Export my records")}
            <small>{t("보유·초기 자산, 목표 비중, 매수·매도 기록 · JSON","Holdings, openings, targets and trades · JSON")}</small></span><Download size={18} aria-hidden="true"/></Button>
          {!open && note && <p role="status">{note}</p>}
          <Button variant="bare" type="button" className={styles.row+" "+styles.danger} ref={trigger} disabled={!summary||!!busy} onClick={()=>{setDownload("");setOpen(true);}} aria-haspopup="dialog">
            {t("회원 탈퇴","Delete account")}<ChevronRight size={17} aria-hidden="true"/></Button>
        </section>
        {context.mode && <SignOutButton storage={storage}/>}
        {open && <dialog className={styles.dialog} ref={dialog} aria-labelledby="close-title" aria-describedby="delete-warning" onCancel={event=>{event.preventDefault();cancel();}}>
          <header><span>{t("기록 관리","Records")}</span><Button variant="bare" type="button" disabled={!!busy} onClick={cancel} aria-label={t("회원 탈퇴 닫기","Close account deletion")}><X size={21} aria-hidden="true"/></Button></header>
          <h2 id="close-title">{t("회원 탈퇴","Delete account")}</h2>
          <p id="delete-warning" className={styles.warning}>{t("삭제 후 복구할 수 없어요.","Deletion is permanent.")}</p>
          {stats}
          <dl className={styles.scope}>
            <div><dt>{t("삭제","Deleted")}</dt><dd>{t("로그인 계정, 모든 계좌의 자산·거래·목표·계획·분석·활동 기록, 저장된 초안과 이 브라우저의 계정 초안","Your login, all accounts, holdings, trades, targets, plans, analysis, activity and drafts, including this browser’s drafts for your account")}</dd></div>
            <div><dt>{t("유지","Kept")}</dt><dd>{t("기기의 원본 사진, 외부 로그인 계정, 증권사 기록","Original photos on this device, external sign-in accounts and broker records")}</dd></div>
          </dl>
          <Button variant="bare" type="button" className={styles.row} disabled={!!busy} onClick={saveFile}>
            <span>{t("삭제 전 내 기록 내보내기","Export before deleting")}
              <small>{t("보유·초기 자산, 목표 비중, 매수·매도 기록만 포함 · JSON","Only holdings, openings, targets and trades · JSON")}</small>
            </span><Download size={18} aria-hidden="true"/>
          </Button>
          {note && <p role="status">{note}</p>}
          <Field className={styles.consent}><Checkbox checked={consent} disabled={!!busy} onChange={event=>setConsent(event.target.checked)}/>{t("복구할 수 없음을 이해하고 회원 탈퇴에 동의합니다.","I understand that account deletion is permanent.")}</Field>
          {error && <p role="alert" className={styles.danger}>{messages[error] ?? messages.unknown}</p>}
          {error==="reauthenticate" && <SignOutButton storage={storage}/>}
          {error==="account_changed" && <Button variant="bare" type="button" className={styles.row} onClick={()=>location.reload()}>{t("새로고침","Reload")}</Button>}
          <footer>
            <Button variant="bare" type="button" disabled={!!busy} onClick={cancel}>{t("취소","Cancel")}</Button>
            <Button variant="bare" type="button" disabled={!consent||!!busy||error==="reauthenticate"||error==="account_changed"} onClick={remove} aria-busy={busy==="delete"}>
              {busy==="delete" ? t("삭제 처리 중…","Deleting…") : error ? t("삭제 다시 시도","Retry deletion") : t("계정 영구 삭제","Delete permanently")}
            </Button>
          </footer>
        </dialog>}
      </>}
    </div>
  </main>;
}
