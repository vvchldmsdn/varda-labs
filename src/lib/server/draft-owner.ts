import "server-only";
import { hash } from "node:crypto";
import { readCurrentSessionSubject, type CurrentSessionSubjectResult } from "@/lib/auth/current-session-subject";

// Match the opaque sign-out/deletion namespace. This is never an authorization token.
export function draftOwner(session: CurrentSessionSubjectResult) {
  return session.state === "authenticated"
    ? hash("sha256", `native-ledger\0${session.provider}\0${session.providerSubject}`)
    : undefined;
}

export async function currentDraftOwner() {
  return draftOwner(await readCurrentSessionSubject());
}

export async function signOutDraftKeys(tenant?: { readonly ownerUserId: string }) {
  const session = await readCurrentSessionSubject();
  const ledger = draftOwner(session);
  if (session.state !== "authenticated" || !ledger) return undefined;
  const ownerId = tenant?.ownerUserId;
  if (!ownerId) return { ledger };
  return {
    ledger,
    holding: hash("sha256", "holding-draft:" + ownerId),
    allocation: hash("sha256", ["contribution-effect", session.provider, session.providerSubject, ownerId].join("\0")),
  };
}
