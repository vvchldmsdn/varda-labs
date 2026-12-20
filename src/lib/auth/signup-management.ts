import "server-only";

import { z } from "zod";
import { sqlClient } from "@/db/client";
import { readActivityIdentity } from "./member-activity-identity";
import { readCurrentNeonSession } from "./current-neon-session";
import { readCurrentSessionSubject } from "./current-session-subject";
import { signupOperatorId, signupTarget } from "./signup-approvals";

async function operator() {
  const configured = signupOperatorId();
  if (!configured) return null;
  const identity = await readActivityIdentity();
  if (!identity?.isAdmin || identity.ownerUserId !== configured || !identity.email) return null;
  const session = await readCurrentSessionSubject();
  if (session.state !== "authenticated" || session.provider !== "neon_auth") return null;
  const live = await readCurrentNeonSession(true);
  if (live.state !== "read" || live.data.user.id !== session.providerSubject ||
      !live.data.session?.id || live.data.session.userId !== session.providerSubject ||
      live.data.user.emailVerified !== true || live.data.user.email?.trim().toLowerCase() !== identity.email) return null;
  return [configured, session.providerSubject];
}

const ACTIVE_MANAGER = `select u.id from app_users u join auth_identities i on i.app_user_id=u.id
  where u.id=$1::uuid and u.status='active' and i.provider='neon_auth'
  and i.provider_subject=$2 and i.status='active'`;

export type PendingApproval = { id: string; kind: string; hint: string; expires: string };

export async function signupApprovals(): Promise<PendingApproval[] | null> {
  const actor = await operator();
  if (!actor) return null;
  const rows = await sqlClient.query(`
    select id, kind, hint, to_char(expires_at at time zone 'Asia/Seoul', 'YYYY.MM.DD HH24:MI') as expires
    from cairn_signup.approvals where operator_id in (${ACTIVE_MANAGER})
    and cancelled_at is null and used_at is null and expires_at>clock_timestamp()
    order by expires_at, id`, actor);
  return rows as PendingApproval[];
}

export async function manageSignup(form: FormData) {
  const actor = await operator();
  if (!actor) return "denied";
  const action = form.get("action");
  const id = z.string().uuid().safeParse(form.get("id"));
  if (!id.success) return "invalid";
  if (action === "cancel") {
    const rows = await sqlClient.query(`
      update cairn_signup.approvals set cancelled_at=clock_timestamp(), hint=null
      where operator_id in (${ACTIVE_MANAGER}) and id=$3::uuid and used_at is null
      and cancelled_at is null and expires_at>clock_timestamp() returning id`, [...actor, id.data]);
    return rows.length === 1 ? "cancelled" : "unchanged";
  }
  const target = signupTarget(form.get("kind"), form.get("target"));
  if (action !== "add" || !target) return "invalid";
  // The request id makes network retries idempotent even after cancellation.
  // Expired invitations cannot be revived by duplicate submissions.
  const result = await sqlClient.transaction(tx => [
    tx.query(`update cairn_signup.approvals set cancelled_at=clock_timestamp(),hint=null
      where operator_id in (${ACTIVE_MANAGER}) and binding=$3 and expires_at<=clock_timestamp()
        and cancelled_at is null and used_at is null`, [...actor, target.binding]),
    tx.query(`with actor as (${ACTIVE_MANAGER}), request as (
        insert into cairn_signup.requests (id) select $3::uuid from actor on conflict do nothing returning id
      )
      insert into cairn_signup.approvals (id,operator_id,kind,binding,hint,expires_at)
      select request.id,actor.id,$4,$5,$6,clock_timestamp()+interval '168 hours' from actor cross join request
      on conflict do nothing returning id`, [...actor, id.data, target.kind, target.binding, target.hint]),
  ]);
  return result.at(-1)?.length === 1 ? "added" : "unchanged";
}
