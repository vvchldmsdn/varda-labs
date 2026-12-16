export async function workspaceRequest(body: { token: string } | { cleanup: true } | { check: true }): Promise<unknown> {
  const response = await fetch("/api/portfolio/workspace", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("workspace_unavailable");
  return response.json();
}
