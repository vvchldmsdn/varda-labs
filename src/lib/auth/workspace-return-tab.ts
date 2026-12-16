import { WORKSPACE_RETURN_MARKER, WORKSPACE_RETURN_SECONDS } from "./workspace-return.ts";

// The cookie merely opts /auth/session into checking the tab. No navigation
// data is shared with another tab, the identity provider or a request header.
export function rememberWorkspaceReturn(token?: string | null) {
  // A provider error returns without the original query. Only that retry
  // leaves this tab's sealed, expiring intent in place. Null cancels it.
  if (token === undefined) return;
  try {
    sessionStorage.removeItem(WORKSPACE_RETURN_MARKER);
    if (!token) return;
    sessionStorage.setItem(WORKSPACE_RETURN_MARKER, token);
    document.cookie = WORKSPACE_RETURN_MARKER + "=1; Path=/auth/session; SameSite=Lax; Max-Age=" +
      WORKSPACE_RETURN_SECONDS + (location.protocol === "https:" ? "; Secure" : "");
  } catch { /* Storage restrictions must not prevent sign-in. */ }
}

export function takeWorkspaceReturn() {
  try {
    const token = sessionStorage.getItem(WORKSPACE_RETURN_MARKER);
    sessionStorage.removeItem(WORKSPACE_RETURN_MARKER);
    return token;
  } catch { return null; }
}
