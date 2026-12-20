import { createReviewedAuthRequest } from "@/lib/auth/auth-transport-api-contract";
import { isEmailPasswordEnabled } from "@/lib/auth/auth-methods";
import { createAuthTransportUpstreamRequest } from "@/lib/auth/auth-transport-request";
import { getAuthTransportRuntime } from "@/lib/auth/auth-transport-runtime";
import { isAuthTransportApiRequestAllowed } from "@/lib/auth/auth-transport-policy";
import { hasPendingSignupEmail } from "@/lib/auth/signup-approvals";

const headers = { "Cache-Control": "private, no-store" };
const path = ["sign-up","email"];

// The generic sign-in and password recovery transport has no authority
// over invitations. Only this exact path may forward a credential signup.
export async function POST(request: Request) {
  const reviewed = await createReviewedAuthRequest(request,path);
  if (reviewed?.kind !== "email" || !reviewed.request || new URL(request.url).search ||
      !isAuthTransportApiRequestAllowed({method:"POST",path})) return new Response(null,{status:404,headers});
  const runtime = getAuthTransportRuntime();
  if (runtime.state!=="ready" || !isEmailPasswordEnabled({VARDA_AUTH_EMAIL_PASSWORD_ENABLED:process.env.VARDA_AUTH_EMAIL_PASSWORD_ENABLED}))
    return new Response(null,{status:runtime.state==="disabled"?404:503,headers});
  try {
    const upstream = createAuthTransportUpstreamRequest(reviewed.request);
    const {email} = await upstream.clone().json();
    if (await hasPendingSignupEmail(email)) {
      const response = await runtime.auth.handler().POST(upstream,{params:Promise.resolve({path})});
      await response.body?.cancel();
    }
  } catch { /* Never forward on lookup failure or disclose membership. */ }
  return Response.json({accepted:true},{headers});
}
