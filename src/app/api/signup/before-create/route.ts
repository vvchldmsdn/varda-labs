import { assessAuthTransportEnvironment } from "@/lib/auth/auth-transport-policy";
import { beforeCreate } from "@/lib/auth/signup-webhook";
import { hasPendingSignupEmail } from "@/lib/auth/signup-approvals";

export const runtime = "nodejs";
export function POST(request: Request) {
  if (assessAuthTransportEnvironment(process.env).state !== "ready") {
    return Response.json({ allowed: false }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  return beforeCreate(request, process.env.NEON_AUTH_BASE_URL!.trim(), hasPendingSignupEmail);
}
