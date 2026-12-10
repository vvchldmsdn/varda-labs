const endpoint = "https://mcp.neon.tech/mcp";
const protocolVersion = "2025-06-18";
const branchLimit = 10_000;

// The grant and the request are both restricted to inventory tools. SQL and
// connection credentials are outside this workflow's scope.
export function neonMcpResource(projectId) {
  const url = new URL(endpoint);
  url.searchParams.set("projectId", projectId);
  url.searchParams.set("readonly", "true");
  url.searchParams.set("secrets", "none");
  for (const category of ["projects", "branches", "endpoints"]) {
    url.searchParams.append("category", category);
  }
  return url;
}

async function rpcResult(response, id) {
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    const body = await response.text();
    for (const event of body.split(/\r?\n\r?\n/)) {
      const data = event.split(/\r?\n/).filter(line => line.startsWith("data:"))
        .map(line => line.slice(5).trimStart()).join("\n");
      if (!data) continue;
      const message = JSON.parse(data);
      if (message.id === id) return message;
    }
    throw new Error("Neon MCP reply was missing");
  }
  return response.json();
}

async function openNeonMcp(projectId, token, request) {
  const url = neonMcpResource(projectId);
  const headers = {
    authorization: "Bearer " + token,
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
  };
  let sequence = 0;
  async function send(method, params, notification = false) {
    const id = notification ? undefined : ++sequence;
    const response = await request(url, {
      method: "POST", headers, redirect: "error", signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    if (!response.ok) throw new Error("Neon MCP HTTP " + response.status);
    if (notification) return;
    const session = response.headers.get("mcp-session-id");
    if (method === "initialize" && session) headers["mcp-session-id"] = session;
    const message = await rpcResult(response, id);
    if (message.jsonrpc !== "2.0" || message.id !== id || message.error || !message.result) {
      throw new Error("Neon MCP rejected " + method);
    }
    return message.result;
  }

  const initialized = await send("initialize", {
    protocolVersion, capabilities: {}, clientInfo: { name: "cairn-neon-lifecycle", version: "1.0.0" },
  });
  if (initialized.protocolVersion !== protocolVersion || !initialized.capabilities?.tools) {
    throw new Error("Neon MCP inventory protocol is unsupported");
  }
  headers["mcp-protocol-version"] = protocolVersion;
  await send("notifications/initialized", undefined, true);
  return async (name, args) => {
    const result = await send("tools/call", { name, arguments: args });
    const data = result.structuredContent?.data;
    if (result.isError || !data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("Neon MCP inventory result is incomplete");
    }
    return data;
  };
}

export async function readNeonMcpProject(projectId, token, request = fetch) {
  const call = await openNeonMcp(projectId, token, request);
  const args = { project_id: projectId };
  const [projectPage, branchPage, endpointPage] = await Promise.all([
    call("describe_project", args),
    call("list_branches", { ...args, limit: branchLimit }),
    call("list_postgres_endpoints", args),
  ]);
  if (projectPage.project?.id !== projectId || !Array.isArray(branchPage.branches) ||
      !Array.isArray(endpointPage.endpoints) || branchPage.branches.length >= branchLimit ||
      [branchPage, endpointPage].some(page => page.pagination?.next || page.pagination?.cursor)) {
    throw new Error("Neon MCP returned a mismatched or paginated inventory");
  }
  return { project: projectPage.project, branchPage, endpoints: endpointPage.endpoints };
}
