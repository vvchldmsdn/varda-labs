import { PLAN_STORAGE_KEY, parseDraft } from "./investment-plan.ts";
import { parsePlanEditor, PLAN_EDITOR_KEY } from "./investment-plan-editor.ts";
import { QUICK_STORAGE_KEY } from "./quick-portfolio.ts";
import { parseQuickWorkspace, QUICK_WORKSPACE_KEY } from "./quick-portfolio-workspace.ts";
import { ACTIVATION_STORAGE_KEY, parseActivationIntent } from "./portfolio-activation.ts";
import { clearPlanReturnCookies, PLAN_RETURN_SOURCE_COOKIE } from "./auth/plan-return.ts";

const keys = [QUICK_STORAGE_KEY, QUICK_WORKSPACE_KEY, PLAN_STORAGE_KEY, PLAN_EDITOR_KEY, ACTIVATION_STORAGE_KEY];

export function financialDraftKey(key: string, owner?: string) {
  return `cairn:draft:${owner ?? "guest"}:${key}`;
}

// Old unscoped records can contain copies of an authenticated portfolio. Never
// restore them as visitor input, including on a device upgrading to this version.
export function financialDraftKeys(owner?: string) {
  return new Set(keys.flatMap(key => [key, financialDraftKey(key), financialDraftKey(key, owner)]));
}

export function financialDraftStorage(owner?: string, storage = localStorage) {
  return {
    getItem: (key: string) => storage.getItem(financialDraftKey(key, owner)),
    setItem: (key: string, value: string) => storage.setItem(financialDraftKey(key, owner), value),
    removeItem: (key: string) => storage.removeItem(financialDraftKey(key, owner)),
  };
}

export const GUEST_HANDOFF = "cairn:guest-save";
export function setGuestHandoff(kind: "quick" | "allocation", id?: string, tab = sessionStorage) {
  if (id) tab.setItem(GUEST_HANDOFF, kind + ":" + id);
  else tab.removeItem(GUEST_HANDOFF);
}

/** Cancelling a save must leave the editable result in place. Only the
 * initiating tab can discard the matching, still unbound activation. */
export function cancelGuestHandoff(explicit = false) {
  try {
    const marker = sessionStorage.getItem(GUEST_HANDOFF);
    if (!marker && !explicit) return;
    sessionStorage.removeItem(GUEST_HANDOFF);
    // The navigation cookies are shared between tabs. A later save from a
    // different calculator must survive this tab's back/restore event.
    const source = document.cookie.split(";").map(cookie => cookie.trim())
      .find(cookie => cookie.startsWith(PLAN_RETURN_SOURCE_COOKIE + "="))?.split("=")[1];
    const otherCalculator = marker && (source === "allocation" || source === "quick") && !marker.startsWith(source + ":");
    if (marker?.startsWith("quick:")) {
      const guest = financialDraftStorage();
      const raw = guest.getItem(ACTIVATION_STORAGE_KEY);
      const activation = parseActivationIntent(raw, guest.getItem(QUICK_STORAGE_KEY));
      if (activation && marker !== "quick:" + activation.draft.id) return;
      if (activation && !activation.intent.sessionKey &&
          guest.getItem(ACTIVATION_STORAGE_KEY) === raw) guest.removeItem(ACTIVATION_STORAGE_KEY);
    } else if (marker?.startsWith("allocation:")) {
      const current = parseDraft(financialDraftStorage().getItem(PLAN_STORAGE_KEY));
      if (current && marker !== "allocation:" + current.id) return;
    }
    if (otherCalculator) return;
  } catch { if (!explicit) return; }
  for (const cookie of clearPlanReturnCookies(location.protocol === "https:")) document.cookie = cookie;
}

// Only an explicit guest save may cross the sign-in boundary. An activation
// already bound to an identity must never be adopted by another identity.
export function takeGuestDraft(owner: string, kind: "quick" | "allocation", storage = localStorage, tab = sessionStorage) {
  const guest = financialDraftStorage(undefined, storage);
  const member = financialDraftStorage(owner, storage);
  const transfer = kind === "quick" ? [QUICK_STORAGE_KEY, ACTIVATION_STORAGE_KEY] : [PLAN_STORAGE_KEY];
  const values = transfer.map(key => guest.getItem(key));
  if (!values[0]) return;
  const activation = kind === "quick" ? parseActivationIntent(values[1], values[0]) : null;
  const id = kind === "quick" ? activation?.draft.id : parseDraft(values[0])?.id;
  if (!id || tab.getItem(GUEST_HANDOFF) !== kind + ":" + id || activation?.intent.sessionKey) return;
  const editorKey = kind === "quick" ? QUICK_WORKSPACE_KEY : PLAN_EDITOR_KEY;
  const editor = guest.getItem(editorKey);
  const editorId = kind === "quick" ? parseQuickWorkspace(editor)?.baseDraftId : parsePlanEditor(editor)?.calculationId;
  // Recheck the snapshot before clearing it. A second tab may have started
  // editing another calculation between the save request and sign-in.
  if (editorId === id && editor) {
    transfer.push(editorKey);
    values.push(editor);
  }
  for (const [i, key] of transfer.entries()) member.setItem(key, values[i]!);
  tab.removeItem(GUEST_HANDOFF);
  for (const [i, key] of transfer.entries()) if (guest.getItem(key) === values[i]) guest.removeItem(key);
}
