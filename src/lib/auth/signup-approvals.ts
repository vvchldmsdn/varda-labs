import "server-only";

import { createHash } from "node:crypto";
import { z } from "zod";
import { sqlClient } from "@/db/client";
import { readCurrentNeonSession } from "./current-neon-session";
import { readCurrentSessionSubject } from "./current-session-subject";
import { isCanonicalSessionProviderSubject } from "./session-subject-binding";

type Subject = Extract<Awaited<ReturnType<typeof readCurrentSessionSubject>>, { state: "authenticated" }>;

export function signupOperatorId() {
  const id = process.env.CAIRN_SIGNUP_OPERATOR_ID;
  return z.string().uuid().safeParse(id).success ? id!.toLowerCase() : null;
}

export function signupTarget(kind: unknown, input: unknown) {
  if (typeof input !== "string") return null;
  const target = kind === "email" ? input.trim().toLowerCase() : input;
  if (kind === "email") {
    if (!z.string().max(254).email().safeParse(target).success) return null;
  } else if ((kind !== "neon_auth" && kind !== "naver") || !isCanonicalSessionProviderSubject(target)) {
    return null;
  }
  const binding = createHash("sha256").update(kind + ":" + target).digest("hex");
  const hint = kind === "email"
    ? target[0] + "•••@" + target.split("@")[1]
    : "•••" + (target.length > 5 ? target.slice(-4) : "");
  return { kind, binding, hint };
}

// The SDK cookie cache can outlive logout or closure. Only a live verified
// Neon session can supply an email. Naver is always matched by subject.
export async function verifiedSignupKeys(session: Subject) {
  const subject = signupTarget(session.provider, session.providerSubject);
  if (!subject) return null;
  if (session.provider === "naver") return { subject: subject.binding, email: null };
  const fresh = await readCurrentNeonSession(true);
  if (fresh.state !== "read" || fresh.data.user.id !== session.providerSubject ||
      fresh.data.user.emailVerified !== true || !fresh.data.session?.id ||
      fresh.data.session.userId !== session.providerSubject) return null;
  return { subject: subject.binding, email: signupTarget("email", fresh.data.user.email)?.binding ?? null };
}

async function pending(first: string, second: string | null) {
  const actor = signupOperatorId();
  if (!actor) return false;
  try {
    const rows = await sqlClient.query(`
      select 1 from cairn_signup.approvals a join app_users u on u.id=a.operator_id
      where a.operator_id=$1::uuid and u.status='active' and a.binding in ($2,$3)
        and exists (select from auth_identities i where i.app_user_id=u.id and i.status='active' and i.provider='neon_auth')
        and a.cancelled_at is null and a.used_at is null and a.expires_at > clock_timestamp()
      limit 1`, [actor, first, second]);
    return rows.length === 1;
  } catch { return false; }
}

export async function hasPendingSignupEmail(input: unknown): Promise<boolean> {
  const email = signupTarget("email", input);
  return email !== null && pending(email.binding, null);
}

export async function canStartSignup() {
  try {
    const session = await readCurrentSessionSubject();
    if (session.state !== "authenticated") return false;
    const keys = await verifiedSignupKeys(session);
    return keys !== null && await pending(keys.subject, keys.email);
  } catch { return false; }
}
