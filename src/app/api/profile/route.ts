import { NextResponse, type NextRequest } from "next/server.js";
import { z } from "zod";
import { isSameOriginAuthRequest, readBoundedAuthBody } from "@/lib/auth/auth-request-validation";
import { expireNaverSessionCookies } from "@/lib/auth/naver-auth-request";
import { closeMember, closureCommitted, currentMember, exportMemberRecords } from "@/lib/auth/member-profile";
import { readSharedBackendRuntime } from "@/lib/shared-backend/runtime";

export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex" };
const reply = (status: string, code: number) => NextResponse.json({ status }, { status: code, headers });
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("status"), receipt: digest }),
  z.strictObject({ action: z.literal("export"), binding: digest }),
  z.strictObject({ action: z.literal("delete"), binding: digest, confirm: z.literal(true), receipt: digest }),
]);

export async function POST(request: NextRequest) {
  if (new URL(request.url).search || !isSameOriginAuthRequest(request) ||
      request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return reply("invalid",400);
  const body = await readBoundedAuthBody(request);
  let parsed;
  try { parsed = command.safeParse(JSON.parse(body ?? "null")); }
  catch { return reply("invalid",400); }
  if (!parsed.success) return reply("invalid",400);
  const input = parsed.data;
  try {
    if (input.action === "status") {
      if ((await readSharedBackendRuntime()).betaAccess !== "service") return reply("unavailable",503);
      // Never clear the current user's cookies by presenting another receipt.
      return (await closureCommitted(input.receipt)) ? reply("deleted",200) : reply("unknown",409);
    }
    const member = await currentMember();
    if (!member || member.binding !== input.binding) return reply("account_changed",409);
    if (input.action === "export") {
      const document = await exportMemberRecords(member);
      return new Response(document, { headers: { ...headers, "Content-Type":"application/json; charset=utf-8",
        "Content-Disposition": 'attachment; filename="cairn-records.json"' } });
    }
    const age = Date.now() - Date.parse(member.signedInAt);
    if (age < 0 || age > 300_000) return reply("reauthenticate",401);
    const result = await closeMember(member, input.receipt);
    if (result === "linked_accounts") return reply("linked_accounts",409);
    if (result !== "deleted") return reply("reauthenticate",401);
    const response = reply("deleted",200);
    for (const {name} of request.cookies.getAll()) {
      if (name.startsWith("__Secure-neon-auth.")) response.cookies.set(name, "", {
        maxAge: 0, path: "/", secure: true, httpOnly: true, sameSite: "strict",
      });
    }
    return expireNaverSessionCookies(request,response);
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? error.code : null;
    if (code === "55P03" || code === "57014") return reply("busy",409);
    if (code === "42501" || code === "42P01" || code === "42883" || code === "3F000") return reply("unavailable",503);
    return reply("unknown",503);
  }
}
