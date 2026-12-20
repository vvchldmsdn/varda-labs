"use client";

import { useActionState, useState } from "react";
import { updateApproval } from "@/app/management/members/actions";
import type { PendingApproval } from "@/lib/auth/signup-management";
import { Button, Field, Form, Input, SectionTitle, Select, Status } from "@/components/cairn-ui";

const kinds: Record<string, string> = { email: "인증 이메일", naver: "네이버 ID", neon_auth: "Neon ID" };

export function SignupApprovals({ approvals, requestId }: { approvals: PendingApproval[]; requestId: string }) {
  const [drafts,setDrafts] = useState<Record<string,string>>({});
  const [message, action, busy] = useActionState(async (_previous:string, form:FormData)=>{
    const result = await updateApproval(form);
    if (result.status==="added") {
      setDrafts(values=>({...values,[String(form.get("kind"))]:""}));
    }
    return result.message;
  }, "");
  const [kind, setKind] = useState("email");
  return <section aria-label="가입 사전 승인" className="my-6 grid gap-3">
    <SectionTitle>가입 사전 승인 · 대기 {approvals.length}건</SectionTitle>
    <Form action={action}>
      <Input type="hidden" name="action" value="add" />
      <Input type="hidden" name="id" value={requestId} />
      <div className="grid items-end gap-2 md:grid-cols-[12rem_minmax(0,1fr)_auto]">
        <Field label="승인 방식">
          <Select name="kind" value={kind} onChange={event => setKind(event.target.value)} disabled={busy}>
            {Object.entries(kinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </Select>
        </Field>
        <Field label={kind === "email" ? "초대할 이메일" : "공급자의 고유 사용자 ID"}>
          <Input name="target" value={drafts[kind] ?? ""} onChange={event=>setDrafts({...drafts,[kind]:event.target.value})}
            type={kind === "email" ? "email" : "text"} autoComplete="off"
            autoCapitalize="none" spellCheck={false} required disabled={busy} />
        </Field>
        <Button type="submit" variant="primary" disabled={busy}>7일간 승인</Button>
      </div>
    </Form>
    {busy || message ? <Status>{busy ? "처리 중" : message}</Status> : null}
    {approvals.map(({ id, kind: source, hint, expires }) =>
      <Form key={id} action={action}>
        <Input type="hidden" name="action" value="cancel" />
        <Input type="hidden" name="id" value={id} />
        <div className="flex items-center justify-between gap-2 border-t border-[var(--line)] pt-3 text-sm">
          <div className="min-w-0 break-all">{kinds[source]} · {hint} · #{id.slice(0,8)}
            <small className="block text-[var(--muted)]">{expires} 만료 · 한국시간</small>
          </div>
          <Button className="shrink-0" type="submit" disabled={busy} aria-label={hint + " #" + id.slice(0,8) + " 승인 취소"}>승인 취소</Button>
        </div>
      </Form>
    )}
  </section>;
}
