import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyBranch, REPOSITORY, runLifecycle } from "../scripts/lib/neon-lifecycle-policy.mjs";
import { api, cursorPages, environmentFingerprint, githubPages, inventoryReader } from "../scripts/lib/neon-lifecycle-inventory.mjs";
import { scratchPlan, validatePolicy } from "../scripts/lib/neon-lifecycle-config.mjs";

const now = Date.parse("2026-12-08T00:00:00Z");
const created = "2026-11-28T00:00:00Z";
const ended = "2026-12-03T00:00:00Z";
const reviewed = "2026-12-06T00:00:00Z";
const head = "a".repeat(40);

function fixture() {
  const preview = {
    projectId: "project-a", id: "br-preview", name: "preview/feature",
    parentId: "br-main", state: "ready", default: false, protected: false,
    createdAt: created, updatedAt: ended, creationSource: "integration", writtenBytes: 1024,
    computeStates: ["idle"],
  };
  const record = {
    projectId: preview.projectId, branchId: preview.id, branchName: preview.name,
    parentId: preview.parentId, createdAt: created, reviewedAt: reviewed, creationSource: "integration",
    origin: "preview", gitRef: "feature", headSha: head, pr: 12, vercelProjectId: "prj_a",
    deploymentIds: ["dpl_a"], disposable: true, evidence: "verification-12", writtenBytes: 1024,
  };
  const pr = {
    number: 12, state: "closed", closed_at: ended, merged_at: ended,
    head: { repo: { full_name: REPOSITORY }, ref: "feature", sha: head }, base: { ref: "master" },
  };
  return {
    complete: true, checks: {}, organizations: [],
    projects: [{ id: "project-a", name: "qa" }],
    branches: [{ ...preview, id: "br-main", name: "main", default: true, parentId: null }, preview],
    github: { pulls: [pr], branches: [{ name: "feature", protected: false, commit: { sha: head } }] },
    vercel: [{ id: "prj_a", deployments: [], aliases: [] }],
    references: { production: new Set(["project-a/br-main"]), retained: new Set() },
    policy: {
      version: 1,
      projects: [{ id: "project-a", productionBranches: ["br-main"], protectedBranches: [], retainedBranches: [], includedBranches: 1, usdPerExtraBranchMonth: 1.5 }],
      vercelProjects: [{ id: "prj_a", integration: "vercel-managed", productionBranch: "master", envFingerprint: "sha256:" + "1".repeat(64) }],
      records: [record],
    },
  };
}
const status = data => classifyBranch(data.branches[1], data, now).state;

test("merged exact head qualifies regardless of commit topology", () => {
  const data = fixture();
  assert.equal(status(data), "DELETE_CANDIDATE");
  data.github.pulls[0].merged_at = null;
  assert.equal(status(data), "ACTIVE");
  data.github.branches = [];
  assert.equal(status(data), "ACTIVE");
});

for (const [name, edit, expected] of [
  ["open or reopened PR", data => { data.github.pulls[0].state = "open"; }, "ACTIVE"],
  ["new PR on the same ref", data => data.github.pulls.push({ ...data.github.pulls[0], number: 13, state: "open" }), "ACTIVE"],
  ["Production reference", data => data.references.production.add("project-a/br-preview"), "PROTECTED"],
  ["Neon protected flag", data => { data.branches[1].protected = true; }, "PROTECTED"],
  ["explicit denylist", data => data.policy.projects[0].protectedBranches.push("br-preview"), "PROTECTED"],
  ["recreated recovery environment", data => { data.policy.projects[0].protectedNames = ["preview/feature"]; }, "PROTECTED"],
  ["Preview mislabeled as scratch", data => {
    Object.assign(data.policy.records[0], { origin: "temporary", isolated: true, endedAt: ended });
    data.policy.projects[0].scratchParentId = "br-main";
  }, "REVIEW_REQUIRED"],
  ["name contradicts PR", data => { data.branches[1].name = data.policy.records[0].branchName = "preview/other"; }, "REVIEW_REQUIRED"],
  ["unregistered live Preview", data => {
    data.policy.records = [];
    data.vercel[0].deployments.push({ id: "dpl_y", gitRef: "feature" });
  }, "ACTIVE"],
  ["parent branch", data => data.branches.push({ ...data.branches[1], id: "br-child", parentId: "br-preview" }), "PROTECTED"],
  ["within 48 hours", data => { data.github.pulls[0].closed_at = "2026-12-07T01:00:00Z"; data.policy.records[0].reviewedAt = "2026-12-07T02:00:00Z"; }, "ACTIVE"],
  ["unknown mapping", data => { data.github.pulls[0].head.sha = "b".repeat(40); }, "REVIEW_REQUIRED"],
  ["unverified creation source", data => { data.branches[1].creationSource = "manual"; }, "REVIEW_REQUIRED"],
  ["data changed since review", data => { data.branches[1].writtenBytes++; }, "REVIEW_REQUIRED"],
  ["incomplete API view", data => { data.complete = false; }, "REVIEW_REQUIRED"],
  ["wrong project", data => { data.branches[1].projectId = "project-b"; }, "REVIEW_REQUIRED"],
  ["retained custom environment", data => data.references.retained.add("project-a/br-preview"), "PROTECTED"],
  ["accessible READY Preview URL", data => data.vercel[0].deployments.push({ id: "dpl_a", gitRef: "feature", retired: false }), "ACTIVE"],
  ["alias for retired deployment", data => data.vercel[0].aliases.push({ deploymentId: "dpl_a" }), "ACTIVE"],
  ["new deployment", data => data.vercel[0].deployments.push({ id: "dpl_new", gitRef: "feature" }), "ACTIVE"],
  ["running compute", data => data.branches[1].computeStates.push("active"), "ACTIVE"],
]) {
  test(name + " blocks deletion", () => {
    const data = fixture();
    edit(data);
    assert.equal(status(data), expected);
  });
}

test("read modes issue no writes and APPLY deletes only verified IDs", async () => {
  let deletes = [];
  let reads = 0;
  const inventory = () => { reads++; return fixture(); };
  const remove = (...target) => { deletes.push(target); return "accepted"; };
  const base = { inventory, remove, now: () => now };
  assert.equal((await runLifecycle({ ...base, mode: "AUDIT" })).actions.length, 0);
  assert.equal(reads, 1);
  assert.equal((await runLifecycle(base)).actions[0].status, "would_delete");
  assert.equal(reads, 3);
  assert.deepEqual(deletes, []);
  await assert.rejects(runLifecycle({ ...base, mode: "APPLY" }), /disabled/);
  assert.equal((await runLifecycle({ ...base, enabled: true, mode: "APPLY" })).actions[0].status, "delete_accepted");
  assert.deepEqual(deletes, [["project-a", "br-preview"]]);
  deletes = [];
});

test("revalidation stops reopening, read loss and concurrent disappearances", async () => {
  for (const [change, expected] of [
    [data => { data.github.pulls[0].state = "open"; }, "open_pr"],
    [data => { data.complete = false; }, "inventory_incomplete"],
    [data => data.branches.pop(), "already_absent"],
    [() => { throw new Error("bad response"); }, "inventory_error"],
  ]) {
    let reads = 0;
    const report = await runLifecycle({
      mode: "APPLY", enabled: true, now: () => now,
      inventory() { const data = fixture(); if (reads++) change(data); return data; },
      remove() { assert.fail("deletion must not run"); },
    });
    assert.equal(report.actions[0].reason, expected);
  }
});

test("failure stops the batch and the limit holds across projects", async () => {
  const inventory = () => {
    const data = fixture();
    data.projects.push({ id: "project-b" });
    data.policy.projects.push({ ...data.policy.projects[0], id: "project-b" });
    data.branches.push({ ...data.branches[0], projectId: "project-b" },
      { ...data.branches[1], projectId: "project-b", id: "br-second" });
    data.policy.records.push({ ...data.policy.records[0], projectId: "project-b", branchId: "br-second" });
    return data;
  };
  const calls = [];
  const params = { mode: "APPLY", enabled: true, inventory, now: () => now };
  const report = await runLifecycle({ ...params, limit: 1, remove: (...ids) => calls.push(ids) });
  assert.deepEqual(calls, [["project-a", "br-preview"]]);
  assert.equal(report.actions[1].reason, "limit");
  const failure = await runLifecycle({ ...params, remove() { throw new Error("provider response"); } });
  assert.deepEqual(failure.actions.map(action => action.status), ["halted"]);
  await assert.rejects(runLifecycle({ ...params, limit: 4 }), /limit/);
});

test("pagination follows GitHub Link and both Neon cursor shapes, and refuses recurrent cursors", async () => {
  const first = "https://api.github.com/repos/a/b/branches?page=1";
  const next = "https://api.github.com/repositories/17/branches?page=2";
  const github = async url => url === first ? { data: [1], headers: new Headers({ link: "<" + next + '>; rel="next"' }) }
    : { data: [2], headers: new Headers() };
  assert.deepEqual(await githubPages(github, first, 17), [1, 2]);
  await assert.rejects(githubPages(github, first, 18), /scope/);
  for (const flag of ["next", "cursor"]) {
    const provider = async url => new URL(url).searchParams.has("cursor")
      ? { data: { branches: [2] } } : { data: { branches: [1], pagination: { [flag]: "opaque" } } };
    assert.deepEqual(await cursorPages(provider, "https://provider.invalid/", "p", "branches", "neon"), [1, 2]);
  }
  const repeated = async () => ({ data: { branches: [], pagination: { next: "opaque" } } });
  await assert.rejects(cursorPages(repeated, "https://provider.invalid/", "p", "branches", "neon"), /terminate/);
});

test("API read backoff never retries a mutation or follows cross-origin URLs", async () => {
  const requests = [];
  const call = api("https://provider.invalid/api/", {
    pause: async () => {},
    request: async (_url, { method }) => {
      requests.push(method);
      return requests.length === 2 ? Response.json({ ok: true }) : new Response(null, { status: 429 });
    },
  });
  await assert.rejects(call("https://other.invalid/"), /scope/);
  assert.equal((await call("test")).data.ok, true);
  await assert.rejects(call("test", { method: "DELETE" }), /429/);
  assert.deepEqual(requests, ["GET", "GET", "DELETE"]);
});

test("environment fingerprint ignores secrets and changes with target edits", () => {
  const entry = { id: "env1", key: "DATABASE_URL", createdAt: 1, updatedAt: 2, target: ["production"], value: "raw" };
  assert.equal(environmentFingerprint([entry]), environmentFingerprint([{ ...entry, value: "sensitive" }]));
  assert.notEqual(environmentFingerprint([entry]), environmentFingerprint([{ ...entry, updatedAt: 3 }]));
});

test("scratch TTL is bounded and requires a dedicated non-production template", () => {
  const data = fixture();
  data.policy.projects.push({ id: "scratch", productionBranches: [], protectedBranches: ["br-template"], retainedBranches: [], scratchParentId: "br-template" });
  data.branches.push({ ...data.branches[0], projectId: "scratch", id: "br-template" });
  validatePolicy(data.policy);
  for (const [purpose, hours] of [["automation", 4], ["check", 24], ["feature", 72], ["integration", 168]]) {
    const plan = scratchPlan(data, "scratch", purpose, now);
    assert.equal(Date.parse(plan.expiresAt) - now, hours * 3600_000);
    assert.equal(plan.body.branch.init_source, "parent-schema");
  }
  assert.throws(() => scratchPlan(data, "project-a", "automation", now), /not verified/);
  assert.throws(() => scratchPlan(data, "scratch", "release", now), /purpose/);
});

test("live adapter verifies actual endpoint ownership, provider identity and env metadata", async () => {
  const data = fixture();
  const endpoint = { id: "ep-prod", branch_id: "br-main", current_state: "active", project_id: "project-a" };
  const reviewedEnv = { id: "e1", updatedAt: 1, key: "DATABASE_URL", target: ["production"], value: "never-log" };
  data.policy.vercelProjects[0].envFingerprint = environmentFingerprint([reviewedEnv]);
  const hash = v => "sha256:" + createHash("sha256").update(v).digest("hex");
  let deny = false;
  const request = async url => {
    const p = url.pathname;
    if (p === "/repos/" + REPOSITORY) return Response.json({ id: 17, default_branch: "master", full_name: REPOSITORY });
    if (p.endsWith(REPOSITORY + "/branches")) return Response.json([...data.github.branches, { name: "master", protected: true, commit: { sha: head } }]);
    if (p.endsWith("/pulls")) return Response.json(data.github.pulls);
    if (p.endsWith("/api/v2/projects/project-a")) return Response.json({ project: data.projects[0] });
    if (p.endsWith("/endpoints")) return deny ? new Response(null, { status: 403 }) : Response.json({ endpoints: [endpoint] });
    if (p.endsWith("/project-a/branches")) return Response.json({ branches: data.branches.map(b => ({
      id: b.id, project_id: b.projectId, name: b.name, parent_id: b.parentId, default: b.default, protected: b.protected,
      current_state: b.state, created_at: b.createdAt, updated_at: b.updatedAt, creation_source: b.creationSource, written_data_bytes: b.writtenBytes,
    })) });
    if (p === "/v9/projects/prj_a") return Response.json({ id: "prj_a", link: { repoId: 17, productionBranch: "master" } });
    if (p === "/v2/teams") return Response.json({ teams: [] });
    if (p === "/v9/projects") return Response.json({ projects: [{ id: "prj_a", link: { repoId: 17 } }] });
    if (p.endsWith("/env")) return Response.json({ envs: [reviewedEnv] });
    if (p === "/v6/deployments") return Response.json({ deployments: [] });
    if (p === "/v4/aliases") return Response.json({ aliases: [] });
    assert.fail("unexpected API path " + p);
  };
  const inventory = inventoryReader({
    policy: data.policy, env: { NEON_LIFECYCLE_READ_TOKEN: "read", VERCEL_LIFECYCLE_READ_TOKEN: "read" },
    productionPins: { expectedNeonIntegrationProjectSha256: hash("project-a"), productionEndpointSha256: hash("ep-prod") }, request,
    expectedHead: head,
  });
  const report = await runLifecycle({ inventory, now: () => now });
  assert.equal(report.complete, true);
  assert.equal(report.actions[0].status, "would_delete");
  assert.equal(report.projects[0].estimatedSavingsUsdPerYear, 18);
  assert.doesNotMatch(JSON.stringify(report), /never-log|ep-prod/);
  data.policy.vercelProjects[0].requiredAliases = ["production.example"];
  assert.equal((await inventory()).complete, false);
  delete data.policy.vercelProjects[0].requiredAliases;
  data.policy.projects[0].retainedBranches = ["absent"];
  assert.equal((await inventory()).complete, false);
  data.policy.projects[0].retainedBranches = [];
  data.policy.projects[0].protectedBranches = ["absent"];
  assert.equal((await inventory()).complete, true);
  data.branches[0].default = false;
  data.branches[1].default = true;
  assert.equal((await inventory()).complete, false);
  data.branches[0].default = true;
  data.branches[1].default = false;
  reviewedEnv.updatedAt++;
  assert.equal((await inventory()).complete, false);
  deny = true;
  const failed = await runLifecycle({ inventory, now: () => now });
  assert.equal(failed.complete, false);
  assert.equal(failed.actions.length, 0);
  assert.match(failed.checks.neon, /403/);
});

test("read job uses scoped Neon MCP and Vercel OAuth, and defers on partial inventory", async () => {
  const data = fixture();
  const endpoint = { id: "ep-prod", branch_id: "br-main", current_state: "active", project_id: "project-a" };
  const reviewedEnv = { id: "e1", updatedAt: 1, key: "DATABASE_URL", target: ["production"] };
  data.policy.vercelProjects[0].envFingerprint = environmentFingerprint([reviewedEnv]);
  const hash = v => "sha256:" + createHash("sha256").update(v).digest("hex");
  const branches = data.branches.map(branch => ({
    id: branch.id, project_id: branch.projectId, name: branch.name, parent_id: branch.parentId,
    default: branch.default, protected: branch.protected, current_state: branch.state,
    created_at: branch.createdAt, updated_at: branch.updatedAt,
    creation_source: branch.creationSource, written_data_bytes: branch.writtenBytes,
  }));
  let truncated = false;
  let vercelDenied = false;
  let foreignCompute = false;
  const calledTools = new Set();
  const request = async (url, options) => {
    assert.equal(options.redirect, "error");
    if (url.hostname === "mcp.neon.tech") {
      assert.equal(options.method, "POST");
      assert.equal(options.headers.authorization, "Bearer neon-oauth");
      assert.equal(url.searchParams.get("projectId"), "project-a");
      assert.equal(url.searchParams.get("readonly"), "true");
      assert.equal(url.searchParams.get("secrets"), "none");
      assert.deepEqual(url.searchParams.getAll("category"), ["projects", "branches", "endpoints"]);
      const { id, method, params } = JSON.parse(options.body);
      if (method === "initialize") {
        return Response.json({ jsonrpc: "2.0", id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } } },
          { headers: { "mcp-session-id": "test-session" } });
      }
      assert.equal(options.headers["mcp-session-id"], "test-session");
      assert.equal(options.headers["mcp-protocol-version"], "2025-06-18");
      if (method === "notifications/initialized") return new Response(null, { status: 202 });
      assert.equal(method, "tools/call");
      assert.equal(params.arguments.project_id, "project-a");
      const payloads = {
        describe_project: { project: { id: "project-a", name: "Test" } },
        list_branches: { branches, pagination: truncated ? { next: "remaining" } : undefined },
        list_postgres_endpoints: { endpoints: [foreignCompute ? { ...endpoint, project_id: "other" } : endpoint] },
      };
      assert.ok(Object.hasOwn(payloads, params.name));
      calledTools.add(params.name);
      const message = { jsonrpc: "2.0", id, result: { structuredContent: { data: payloads[params.name] } } };
      return params.name === "list_branches"
        ? new Response("event: message\r\ndata: " + JSON.stringify(message) + "\r\n\r\n",
          { headers: { "content-type": "text/event-stream" } })
        : Response.json(message);
    }
    assert.equal(options.method, "GET");
    assert.notEqual(url.hostname, "console.neon.tech");
    const path = url.pathname;
    if (url.hostname === "api.github.com") {
      if (path === "/repos/" + REPOSITORY) return Response.json({ id: 17, default_branch: "master", full_name: REPOSITORY });
      if (path.endsWith("/branches")) return Response.json([...data.github.branches, { name: "master", protected: true, commit: { sha: head } }]);
      if (path.endsWith("/pulls")) return Response.json(data.github.pulls);
    }
    assert.equal(url.hostname, "api.vercel.com");
    assert.equal(options.headers.authorization, "Bearer vercel-oauth");
    if (vercelDenied) return new Response(null, { status: 403 });
    if (path === "/v9/projects/prj_a") return Response.json({ id: "prj_a", link: { repoId: 17, productionBranch: "master" } });
    if (path === "/v2/teams") return Response.json({ teams: [] });
    if (path === "/v9/projects") return Response.json({ projects: [] });
    if (path.endsWith("/env")) {
      assert.equal(url.searchParams.get("decrypt"), "false");
      return Response.json({ envs: [reviewedEnv] });
    }
    if (path === "/v6/deployments") return Response.json({ deployments: [] });
    if (path === "/v4/aliases") return Response.json({ aliases: [] });
    assert.fail("unexpected API path " + path);
  };
  const inventory = inventoryReader({
    policy: data.policy, env: { NEON_LIFECYCLE_MCP_READ_TOKEN: "neon-oauth", VERCEL_LIFECYCLE_OAUTH_READ_TOKEN: "vercel-oauth" },
    productionPins: { expectedNeonIntegrationProjectSha256: hash("project-a"), productionEndpointSha256: hash("ep-prod") }, request,
    includeUsage: true,
  });
  const report = await runLifecycle({ inventory, now: () => now });
  assert.equal(report.complete, true);
  assert.deepEqual(calledTools, new Set(["describe_project", "list_branches", "list_postgres_endpoints"]));
  assert.equal(report.checks.usage, "unavailable with the project-scoped MCP grant");
  assert.equal(report.actions[0].status, "would_delete");
  truncated = true;
  const incomplete = await runLifecycle({ inventory, now: () => now });
  assert.match(incomplete.checks.neon, /paginated inventory/);
  assert.equal(incomplete.complete, false);
  assert.equal(incomplete.actions.length, 0);
  truncated = false;
  foreignCompute = true;
  assert.equal((await inventory()).complete, false);
  foreignCompute = false;
  vercelDenied = true;
  const denied = await runLifecycle({ inventory, now: () => now });
  assert.equal(denied.checks.neon, "ok");
  assert.match(denied.checks.vercel, /403/);
  assert.equal(denied.actions.length, 0);
});
