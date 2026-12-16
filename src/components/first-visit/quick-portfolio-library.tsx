"use client";
import { financialDraftStorage } from "@/lib/financial-draft-storage";
import Link from "next/link";
import { clearPlanReturnCookies } from "@/lib/auth/plan-return";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createQuickDraft, parseQuickDraft, QUICK_STORAGE_KEY, type QuickDraft, type QuickInput } from "@/lib/quick-portfolio";
import { ContinueWithPortfolio } from "./portfolio-activation";
import { QuickResults } from "./quick-results";
import { useI18n } from "@/components/i18n/locale-provider";
import { intlLocale } from "@/lib/i18n/locale";
import styles from "./quick-portfolio.module.css";
import { Button as CairnButton, SectionTitle as CairnSectionTitle, Status as CairnStatus } from "@/components/cairn-ui";

type Saved = { id: string; input: QuickInput; createdAt: string };
export function QuickPortfolioLibrary({ draftOwner, onVisibility }: { draftOwner?: string; localAuthDisabled?: boolean; onVisibility?: (visible: boolean) => void }) {
  const { locale, t } = useI18n();
  const router = useRouter();
  const [draft, setDraft] = useState<QuickDraft | null>(null), [saved, setSaved] = useState<Saved[]>([]), [selected, setSelected] = useState<Saved | null>(null);
  const [access, setAccess] = useState<"loading" | "guest" | "ready" | "unlinked" | "unavailable">("loading");
  const [error, setError] = useState(""), [message, setMessage] = useState("");
  const [pending, setPending] = useState(false); const lock = useRef(false);
  const generation=useRef(0),controller=useRef<AbortController|null>(null),sessionKey=useRef("");
  const invalidateRequest=useCallback(()=>{generation.current++;controller.current?.abort();sessionKey.current="";},[]);
  const conceal=useCallback(()=>{invalidateRequest();setAccess("loading");setSaved([]);setSelected(null);setMessage("");},[invalidateRequest]);
  const load = useCallback(async () => {
    conceal(); const token=generation.current,abort=new AbortController();controller.current=abort;
    try { const response=await fetch("/api/portfolio-drafts",{cache:"no-store",headers:{"X-Cairn-Draft-Owner":draftOwner ?? "guest"},signal:abort.signal});const data=await response.json();
      if(token!==generation.current||abort.signal.aborted)return;
      if ((response.status === 401 && draftOwner) || data.error === "account_changed") { setDraft(null); window.location.reload(); return; }
      if(response.status===401||response.status===409){setAccess(response.status===401?"guest":"unlinked");return;}
      if(!response.ok||typeof data.sessionKey!=="string"||!Array.isArray(data.drafts)){setAccess("unavailable");return;}
      sessionKey.current=data.sessionKey;setSaved(data.drafts);setAccess("ready");
    }catch{if(token===generation.current&&!abort.signal.aborted)setAccess("unavailable");}
  },[conceal, draftOwner]);
  useEffect(()=>{const focus=()=>{void load()},visibility=()=>{if(document.visibilityState==='visible')focus();else conceal()};window.addEventListener('focus',focus);document.addEventListener('visibilitychange',visibility);return()=>{invalidateRequest();window.removeEventListener('focus',focus);document.removeEventListener('visibilitychange',visibility)}},[load,conceal,invalidateRequest]);
  useEffect(() => { const frame = requestAnimationFrame(() => { try { const restored = parseQuickDraft(financialDraftStorage(draftOwner).getItem(QUICK_STORAGE_KEY)); setDraft(restored); if (!restored) financialDraftStorage(draftOwner).removeItem(QUICK_STORAGE_KEY); } catch { setError("브라우저의 임시 자산 입력을 복원하지 못했습니다."); } void load(); }); return () => cancelAnimationFrame(frame); }, [draftOwner, load]);
  useEffect(() => { if (!draft) return; const timer = setTimeout(() => { try { const current = parseQuickDraft(financialDraftStorage(draftOwner).getItem(QUICK_STORAGE_KEY)); if (!current || current.id === draft.id) financialDraftStorage(draftOwner).removeItem(QUICK_STORAGE_KEY); } catch {} setDraft(null); setMessage("임시 자산 입력의 24시간 보관 기간이 끝났습니다."); }, Math.max(0, draft.expiresAt - Date.now())); return () => clearTimeout(timer); }, [draftOwner, draft]);
  async function remove(id: string) { if (lock.current || access !== "ready" || !sessionKey.current) return; lock.current = true; setPending(true); setError("");const token=generation.current,actor=sessionKey.current;
    try { const response = await fetch("/api/portfolio-drafts", { method: "DELETE", headers: { "Content-Type": "application/json", "X-Cairn-Plan-Session":sessionKey.current }, body: JSON.stringify({ id }) }); const data = await response.json(); if(token!==generation.current)return;if(data.error==="account_changed" || response.status===401 || response.status===403 || data.error==="identity_unlinked"){await load();return;} if (!response.ok && !(response.status === 404 && data.error === "draft_not_found")) throw new Error(); await load(); if(sessionKey.current===actor)setMessage("간편 포트폴리오를 계정에서 삭제했습니다."); } catch { if(token===generation.current)setError("삭제하지 못했습니다. 다시 시도해 주세요."); } finally { lock.current = false; setPending(false); }
  }
  function reuse(value: Saved, holdings = false) { if(access!=="ready"||!sessionKey.current)return;try { financialDraftStorage(draftOwner).setItem(QUICK_STORAGE_KEY, JSON.stringify({ ...createQuickDraft(value.input), id: value.id })); router.push(holdings ? "/portfolio/holdings/new?from=quick" : "/try/analyze"); } catch { setError("브라우저에 입력을 옮기지 못했습니다. 사이트 데이터 저장을 허용해 주세요."); } }
  const visible = Boolean(draft || saved.length || selected || message || error);
  useEffect(() => { onVisibility?.(visible); }, [onVisibility, visible]);
  if (!visible) return null;
  return <section className={styles.saved} aria-label={t("간편 포트폴리오 저장", "Saved portfolio inputs")}><p className={styles.eyebrow}>MY PORTFOLIO</p><CairnSectionTitle>{t("입력은 한 번, 내 포트폴리오는 계속.", "Enter once. Keep your portfolio.")}</CairnSectionTitle>
    {message ? <CairnStatus as="p" tone="neutral" role="status">{t(message, libraryMessages[message])}</CairnStatus> : null}{error ? <CairnStatus as="p" tone="danger" role="alert" className={styles.error}>{t(error, libraryMessages[error])}</CairnStatus> : null}
    {draft && access === "loading" ? <CairnStatus as="p" tone="neutral" role="status">{t("저장 연결을 확인하고 있어요.", "Checking your saved inputs.")}</CairnStatus> : null}
    {draft && (access === "guest" || access === "ready" || access === "unlinked") ? <div className={styles.actions}><ContinueWithPortfolio draftOwner={draftOwner} draft={draft} signedIn={access !== "guest"} /></div> : null}
    {draft && access === "unavailable" ? <div className={styles.saveNotice}><p>{t("지금은 저장할 수 없어요. 입력은 그대로 남아 있습니다.", "Saving is unavailable right now. Your inputs are still here.")}</p><CairnButton variant="secondary" type="button" onClick={() => void load()}>{t("다시 확인", "Try again")}</CairnButton></div> : null}
    {draft && (!draftOwner || access === "ready" || access === "unlinked") ? <><QuickResults input={draft.input} /><div className={styles.actions}><Link href="/try/analyze" onClick={() => { for (const cookie of clearPlanReturnCookies(location.protocol === "https:")) document.cookie = cookie; }}>{t("내 입력으로 돌아가기", "Back to my inputs")}</Link></div></> : null}
    {access === "ready" && selected ? <><CairnSectionTitle level="h3">{t("저장한 간편 포트폴리오", "Saved portfolio")}</CairnSectionTitle><QuickResults input={selected.input} /><div className={styles.actions}><CairnButton variant="primary" className={styles.primary} onClick={() => reuse(selected)}>{t("금액을 바꿔 다시 확인", "Edit amounts")}</CairnButton><CairnButton variant="secondary" onClick={() => reuse(selected, true)}>{t("수량을 추가해 실제 자산으로 등록", "Add actual quantities")}</CairnButton><Link href={`/portfolio/research?draft=${encodeURIComponent(selected.id)}`} onClick={() => { try { financialDraftStorage(draftOwner).setItem(QUICK_STORAGE_KEY, JSON.stringify({ ...createQuickDraft(selected.input), id: selected.id })); } catch { /* The account copy remains available. */ } }}>{t("가상 비교 · 시뮬레이션", "Comparisons and simulation")}</Link></div></> : null}
    {access === "ready" && saved.length ? <><CairnSectionTitle level="h3">{t("내 간편 포트폴리오", "My saved portfolios")}</CairnSectionTitle>{saved.map(value => <article key={value.id}><p>{value.input.rows.map(row => row.name).join(" · ")}</p><p className={styles.note}>{new Date(value.createdAt).toLocaleDateString(intlLocale(locale), { timeZone: value.input.timeZone ?? "Asia/Seoul" })} · {value.input.currency} · {t(`${value.input.rows.length}개 자산`, `${value.input.rows.length} assets`)}</p><div className={styles.actions}><CairnButton variant="secondary" onClick={() => setSelected(value)}>{t("구성 보기", "View composition")}</CairnButton><CairnButton variant="secondary" onClick={() => reuse(value)}>{t("금액 수정", "Edit amounts")}</CairnButton><details><summary>{t("삭제", "Delete")}</summary><p className={styles.note}>{t("계정에서 이 간편 포트폴리오를 삭제합니다. 되돌릴 수 없습니다.", "This permanently deletes these portfolio inputs from your account.")}</p><CairnButton variant="secondary" disabled={pending} onClick={() => void remove(value.id)}>{t("간편 포트폴리오 삭제 확인", "Confirm deletion")}</CairnButton></details></div></article>)}</> : null}
  </section>;
}

const libraryMessages: Record<string, string> = {
  "브라우저의 임시 자산 입력을 복원하지 못했습니다.": "Could not restore your temporary inputs from this browser.",
  "임시 자산 입력의 24시간 보관 기간이 끝났습니다.": "Your temporary inputs expired after 24 hours.",
  "간편 포트폴리오를 계정에서 삭제했습니다.": "Portfolio inputs deleted from your account.",
  "삭제하지 못했습니다. 다시 시도해 주세요.": "Could not delete. Please try again.",
  "브라우저에 입력을 옮기지 못했습니다. 사이트 데이터 저장을 허용해 주세요.": "Allow site storage in your browser to continue with these inputs.",
};
