import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { readNeonMcpProject } from "./neon-lifecycle-mcp.mjs";
import { DEFAULT_BRANCH, REPOSITORY, mtdProjection } from "./neon-lifecycle-policy.mjs";

const githubBase = "https://api.github.com/";
const neonBase = "https://console.neon.tech/api/v2/";
const vercelBase = "https://api.vercel.com/";
const hash = value => "sha256:" + createHash("sha256").update(value).digest("hex");
const part = encodeURIComponent;

export class InventoryError extends Error {}

export function api(base, { token, request = fetch, pause = wait } = {}) {
  const baseUrl = new URL(base);
  return async function call(path, { method = "GET", allowAbsent = false, body } = {}) {
    const url = new URL(path, baseUrl);
    if (url.origin !== baseUrl.origin || !url.pathname.startsWith(baseUrl.pathname)) {
      throw new InventoryError("Provider pagination left its API scope");
    }
    const headers = { accept: "application/json", "user-agent": "cairn-neon-lifecycle" };
    if (token) headers.authorization = "Bearer " + token;
    if (body) headers["content-type"] = "application/json";
    for (let attempt = 0; attempt < 3; attempt++) {
      let response;
      try {
        response = await request(url, {
          method, headers, redirect: "error", body: body && JSON.stringify(body),
          signal: AbortSignal.timeout(20_000),
        });
      } catch {
        if (method !== "GET" || attempt === 2) throw new InventoryError(baseUrl.hostname + " connection failed");
        await pause(1000 * (attempt + 1));
        continue;
      }
      if (response.status === 404 && allowAbsent) return { absent: true };
      if (response.ok) {
        if (response.status === 204) return { data: null, headers: response.headers };
        try {
          return { data: await response.json(), headers: response.headers };
        } catch {
          throw new InventoryError(baseUrl.hostname + " returned invalid JSON");
        }
      }
      const rateLimited = response.status === 429 || (response.status === 403 &&
        (response.headers.has("retry-after") || response.headers.get("x-ratelimit-remaining") === "0"));
      if (method !== "GET" || attempt === 2 || (!rateLimited && response.status < 500)) {
        throw new InventoryError(baseUrl.hostname + " HTTP " + response.status);
      }
      const retry = response.headers.get("retry-after");
      const delay = retry !== null
        ? (/^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now())
        : 1000 * (attempt + 1);
      if (delay > 30_000) throw new InventoryError(baseUrl.hostname + " rate-limit window exceeds this run");
      await pause(Math.max(1000, Number.isFinite(delay) ? delay : 0));
    }
    throw new InventoryError("Provider request did not finish");
  };
}

export async function githubPages(call, path, repositoryId) {
  const original = new URL(path, githubBase);
  const alternate = Number.isInteger(repositoryId)
    ? original.pathname.replace(/^\/repos\/[^/]+\/[^/]+\//, "/repositories/" + repositoryId + "/") : null;
  return collectPages(original.href, async next => {
    const { data, headers } = await call(next);
    const link = headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
    if (link) {
      const url = new URL(link);
      if (url.origin !== original.origin || ![original.pathname, alternate].includes(url.pathname) ||
          [...original.searchParams].some(([key, value]) => key !== "page" && url.searchParams.get(key) !== value)) {
        throw new InventoryError("GitHub list pagination changed scope");
      }
    }
    return { rows: data, next: link };
  });
}

export async function cursorPages(call, base, path, field, provider, inspect) {
  const original = new URL(path, base);
  return collectPages(original.href, async next => {
    const { data } = await call(next);
    inspect?.(data);
    const cursor = provider === "neon" ? data?.pagination?.next ?? data?.pagination?.cursor : data?.pagination?.next;
    const url = new URL(original);
    if (cursor != null && cursor !== "") url.searchParams.set(provider === "neon" ? "cursor" : "until", cursor);
    return { rows: data?.[field], next: cursor == null || cursor === "" ? undefined : url.href };
  });
}

async function collectPages(first, page) {
  const visited = new Set();
  const result = [];
  for (let url = first; url;) {
    if (visited.has(url) || visited.size >= 1000) throw new InventoryError("Provider pagination did not terminate");
    visited.add(url);
    const { rows, next } = await page(url);
    if (!Array.isArray(rows)) throw new InventoryError("Provider list was incomplete");
    result.push(...rows);
    url = next;
  }
  return result;
}

function uniqueRows(rows, key, label) {
  const ids = new Set();
  for (const row of rows) {
    const id = key(row);
    if (!id || ids.has(id)) throw new InventoryError(label + " list contained missing or duplicate identifiers");
    ids.add(id);
  }
  return rows;
}

export async function githubInventory(call) {
  const path = "repos/" + REPOSITORY;
  const { data: repo } = await call(path);
  if (repo.full_name !== REPOSITORY || repo.default_branch !== DEFAULT_BRANCH || !Number.isInteger(repo.id)) {
    throw new InventoryError("GitHub repository identity changed");
  }
  const [branches, pulls] = await Promise.all([
    githubPages(call, path + "/branches?per_page=100", repo.id), githubPages(call, path + "/pulls?state=all&per_page=100", repo.id),
  ]);
  uniqueRows(branches, row => row.name, "Git branches");
  uniqueRows(pulls, row => row.number, "Pull requests");
  if (!branches.some(row => row.name === DEFAULT_BRANCH) || branches.some(row => !row.commit?.sha || typeof row.protected !== "boolean") ||
      pulls.some(row => !row.head?.sha || !row.head?.ref || !row.base?.ref || !["open", "closed"].includes(row.state))) {
    throw new InventoryError("GitHub branch or PR metadata is incomplete");
  }
  return { repo, branches, pulls };
}

const neonPages = (call, path, field) => cursorPages(call, neonBase, path, field, "neon");
const vercelPages = (call, path, field) => cursorPages(call, vercelBase, path, field, "vercel");

function addNeonProjectInventory(project, projectBranches, endpoints, annotations, productionPins, result) {
  const previewRefs = new Map();
  for (const annotation of annotations) {
    const gitRef = annotation.value?.["github-commit-ref"];
    if (annotation.object?.type === "branch" && typeof gitRef === "string" &&
        /^[A-Za-z0-9._/-]{1,250}$/.test(gitRef)) previewRefs.set(annotation.object.id, gitRef);
  }
  uniqueRows(projectBranches, row => row.id, "Neon branches");
  uniqueRows(endpoints, row => row.id, "Neon endpoints");
  const branchIds = new Set(projectBranches.map(row => row.id));
  if (projectBranches.filter(row => row.default === true).length !== 1 ||
      projectBranches.some(row => row.project_id !== project.id || typeof row.default !== "boolean" || typeof row.protected !== "boolean" ||
        !row.name || !row.current_state || !Number.isFinite(Date.parse(row.created_at)) ||
        (row.parent_id && !branchIds.has(row.parent_id))) ||
      endpoints.some(endpoint => endpoint.project_id !== project.id || !endpoint.current_state ||
        !branchIds.has(endpoint.branch_id))) {
    throw new InventoryError("Neon branch hierarchy or compute inventory is incomplete");
  }
  if (hash(project.id) === productionPins.expectedNeonIntegrationProjectSha256) {
    result.pinned.push(...endpoints.filter(row => hash(row.id) === productionPins.productionEndpointSha256)
      .map(row => project.id + "/" + row.branch_id));
  }
  const byBranch = Object.groupBy(endpoints, row => row.branch_id);
  for (const branch of projectBranches) {
    const computes = byBranch[branch.id] ?? [];
    result.branches.push({
      projectId: project.id, id: branch.id, name: branch.name, state: branch.current_state,
      parentId: branch.parent_id ?? null, default: branch.default, protected: branch.protected,
      creationSource: branch.creation_source ?? null,
      writtenBytes: branch.written_data_bytes ?? null,
      providerGitRef: previewRefs.get(branch.id) ?? null,
      createdAt: branch.created_at, updatedAt: branch.updated_at, expiresAt: branch.expires_at ?? null,
      lastActiveAt: computes.filter(row => row.last_active)
        .map(row => row.last_active).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null,
      computeStates: computes.flatMap(row => row.pending_state ? [row.current_state, row.pending_state] : [row.current_state]),
      computeFingerprints: computes.map(row => hash(row.id)),
    });
  }
  result.projects.push(project);
}

async function neonInventory(call, policy, productionPins) {
  // Project-scoped credentials must not require access to unrelated projects or organizations.
  const result = { projects: [], branches: [], pinned: [], organizations: [] };
  for (const { id } of policy.projects) {
    const projectPath = "projects/" + part(id);
    const { data } = await call(projectPath);
    if (data?.project?.id !== id) throw new InventoryError("Unexpected Neon project identity");
    const project = { id, name: data.project.name, organizationId: data.project.org_id ?? null };
    if (project.organizationId && !result.organizations.some(org => org.id === project.organizationId)) {
      result.organizations.push({ id: project.organizationId });
    }
    const annotations = [];
    const [projectBranches, endpoints] = await Promise.all([
      cursorPages(call, neonBase, projectPath + "/branches?limit=100", "branches", "neon", page => {
        annotations.push(...Object.values(page?.annotations ?? {}));
      }),
      neonPages(call, projectPath + "/endpoints", "endpoints"),
    ]);
    addNeonProjectInventory(project, projectBranches, endpoints, annotations, productionPins, result);
  }
  return result;
}

async function neonMcpInventory(token, request, policy, productionPins) {
  const result = { projects: [], branches: [], pinned: [], organizations: [] };
  for (const entry of policy.projects) {
    let data;
    try {
      data = await readNeonMcpProject(entry.id, token, request);
    } catch (error) {
      const detail = /^Neon MCP (HTTP \d{3}|returned a mismatched or paginated inventory|inventory result is incomplete|inventory protocol is unsupported)$/
        .test(error.message) ? error.message : "Neon MCP inventory request failed";
      throw new InventoryError(detail);
    }
    const { project, branchPage, endpoints } = data;
    addNeonProjectInventory({ id: project.id, name: project.name, organizationId: project.org_id ?? null },
      branchPage.branches, endpoints, Object.values(branchPage.annotations ?? {}), productionPins, result);
  }
  return result;
}

// An operator verifies actual env targets and records immutable branch IDs.
// A change to any of the environment metadata invalidates the attestation.
export function environmentFingerprint(rows) {
  uniqueRows(rows, row => row.id, "Vercel environment");
  if (rows.some(row => !row.key || !Number.isFinite(row.updatedAt ?? row.createdAt))) {
    throw new InventoryError("Vercel environment metadata is incomplete");
  }
  const canonical = rows.map(row => [
    row.id, row.key, row.type, row.createdAt, row.updatedAt, row.gitBranch,
    [row.target ?? []].flat().sort(), [...(row.customEnvironmentIds ?? [])].sort(),
    row.configurationId, row.integrationConfigurationId,
  ]).sort(([a], [b]) => a.localeCompare(b));
  return hash(JSON.stringify(canonical));
}

async function vercelInventory(call, configured, github) {
  const teams = uniqueRows(await vercelPages(call, "v2/teams?limit=100", "teams"), row => row.id, "Vercel teams");
  const projects = new Map();
  for (const team of [null, ...teams]) {
    const query = "v9/projects?limit=100" + (team ? "&teamId=" + part(team.id) : "");
    const visible = await vercelPages(call, query, "projects");
    for (const row of uniqueRows(visible, project => project.id, "Vercel projects")) {
      if (String(row.link?.repoId) === String(github.repo.id)) projects.set(row.id, { id: row.id, teamId: team?.id });
    }
  }
  for (const project of configured) projects.set(project.id, project);
  const list = [];
  for (const project of projects.values()) {
    const scope = project.teamId ? "teamId=" + part(project.teamId) : "";
    const extra = scope ? "&" + scope : "";
    const route = "v10/projects/" + part(project.id);
    const [{ data }, env, deployments, aliases] = await Promise.all([
      call("v9/projects/" + part(project.id) + (scope ? "?" + scope : "")),
      cursorPages(call, vercelBase, route + "/env?decrypt=false" + extra, "envs", "vercel", page => {
        if (page.hiddenProductionEnvCount) throw new InventoryError("Vercel hides production metadata");
      }),
      vercelPages(call, "v6/deployments?limit=100&projectId=" + part(project.id) + extra, "deployments"),
      vercelPages(call, "v4/aliases?limit=100&projectId=" + part(project.id) + extra, "aliases"),
    ]);
    if (data.id !== project.id || String(data.link?.repoId) !== String(github?.repo.id)) {
      throw new InventoryError("Vercel project is not bound to the expected GitHub repository");
    }
    uniqueRows(deployments, row => row.uid, "Vercel deployments");
    uniqueRows(aliases, row => row.uid, "Vercel aliases");
    if (deployments.some(row => !Number.isFinite(row.createdAt ?? row.created)) ||
        aliases.some(row => !(row.deploymentId ?? row.deployment?.id ?? row.deployment?.uid))) {
      throw new InventoryError("Vercel deployment or alias metadata is incomplete");
    }
    list.push({
      id: data.id,
      productionBranch: data.link.productionBranch ?? null,
      envFingerprint: environmentFingerprint(env),
      environmentCount: env.length,
      deployments: deployments.map(row => ({
        id: row.uid, gitRef: row.meta?.githubCommitRef ?? row.gitSource?.ref ?? null,
        target: row.target, createdAt: row.createdAt ?? row.created,
        state: row.readyState ?? row.state ?? null,
        // An entry visible in this inventory can be retained or recoverable.
        retired: false,
      })),
      aliases: aliases.map(row => ({
        deploymentId: row.deploymentId ?? row.deployment?.id ?? row.deployment?.uid,
        hostname: typeof row.alias === "string" && /^[a-z0-9.-]+$/i.test(row.alias) ? row.alias : null,
      })),
    });
  }
  return list;
}

export function inventoryReader({ policy, env, productionPins, request, includeUsage = false, expectedHead }) {
  const githubCall = api(githubBase, { token: env.GITHUB_TOKEN, request });
  const neonCall = api(neonBase, { token: env.NEON_LIFECYCLE_READ_TOKEN, request });
  const mcpToken = env.NEON_LIFECYCLE_MCP_READ_TOKEN;
  const vercelToken = env.VERCEL_LIFECYCLE_OAUTH_READ_TOKEN || env.VERCEL_LIFECYCLE_READ_TOKEN;
  const vercelCall = api(vercelBase, { token: vercelToken, request });
  const readNeon = mcpToken ? () => neonMcpInventory(mcpToken, request, policy, productionPins) :
    env.NEON_LIFECYCLE_READ_TOKEN && (() => neonInventory(neonCall, policy, productionPins));
  return async () => {
    const checks = {};
    const read = async (name, load) => {
      try {
        if (!load) throw new InventoryError("credentials or target configuration missing");
        const value = await load();
        checks[name] = "ok";
        return value;
      } catch (error) {
        checks[name] = error instanceof InventoryError ? error.message : "inventory request or validation failed";
        return null;
      }
    };
    const [github, neon] = await Promise.all([
      read("github", () => githubInventory(githubCall)),
      read("neon", readNeon),
    ]);
    const headMatches = !expectedHead || github?.branches.find(branch => branch.name === DEFAULT_BRANCH)?.commit.sha === expectedHead;
    if (!headMatches) checks.github = "trusted workflow commit is no longer the default-branch tip";
    const vercel = await read("vercel", github && vercelToken &&
      (() => vercelInventory(vercelCall, policy.vercelProjects, github)));
    const expected = new Set(policy.projects.flatMap(project => project.productionBranches.map(id => project.id + "/" + id)));
    const production = new Set([...expected, ...(neon?.pinned ?? [])]);
    const retained = new Set(policy.projects.flatMap(project => project.retainedBranches.map(id => project.id + "/" + id)));
    const productionVerified = neon?.pinned.length === 1 && expected.has(neon.pinned[0]) &&
      neon.branches.some(row => row.default && !row.expiresAt && row.projectId + "/" + row.id === neon.pinned[0]) &&
      [...production, ...retained].every(ref => neon.branches.some(row => row.projectId + "/" + row.id === ref));
    checks.production = productionVerified ? "ok" : "pinned Production endpoint or protected branch references unverified";
    const environmentsVerified = vercel?.length && vercel.every(project => {
      const expectedEnv = policy.vercelProjects.find(item => item.id === project.id);
      return expectedEnv && (expectedEnv.requiredAliases ?? []).every(host =>
        project.aliases.some(alias => alias.hostname === host && project.deployments.some(deployment =>
          deployment.id === alias.deploymentId && deployment.target === "production" && deployment.state === "READY"))) &&
        expectedEnv.integration !== "unverified" && project.productionBranch === expectedEnv.productionBranch &&
        project.envFingerprint === expectedEnv.envFingerprint;
    });
    checks.environments = environmentsVerified ? "ok" : "Vercel environment attestation missing or changed";
    if (includeUsage && neon && mcpToken) checks.usage = "unavailable with the project-scoped MCP grant";
    const usage = includeUsage && neon && !mcpToken
      ? await read("usage", () => branchUsage(neonCall, neon, policy, Date.now())) : null;
    return {
      policy, checks, complete: !!(github && headMatches && neon && vercel && productionVerified && environmentsVerified && policy.projects.length),
      github: github ?? { branches: [], pulls: [] }, vercel: vercel ?? [],
      references: { production, retained }, projects: neon?.projects ?? [], branches: neon?.branches ?? [],
      organizations: neon?.organizations ?? [],
      usage,
    };
  };
}

export function deleteClient(token) {
  const call = api(neonBase, { token });
  return async (projectId, branchId) => {
    await call("projects/" + part(projectId) + "/branches/" + part(branchId), { method: "DELETE" });
    return "accepted";
  };
}

async function branchUsage(call, neon, policy, now) {
  const date = new Date(now);
  const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  const through = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  if (start >= through) return [];
  const estimatedHoursPerMonth = (Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) - start) / 3_600_000;
  const output = [];
  for (const org of neon.organizations) {
    const params = new URLSearchParams({
      org_id: org.id, from: new Date(start).toISOString(), to: new Date(through).toISOString(),
      granularity: "daily", metrics: "extra_branches_month", limit: "100",
    });
    const rows = await neonPages(call, "consumption_history/v2/projects?" + params, "projects");
    for (const row of uniqueRows(rows, row => row.project_id, "Neon consumption")) {
      const config = policy.projects.find(project => project.id === row.project_id);
      if (!config) continue;
      const roots = neon.branches.filter(branch => branch.projectId === row.project_id && !branch.parentId).length;
      const childAllowance = config?.includedBranches != null && roots > 0 ? Math.max(0, config.includedBranches - roots) : null;
      let childHours = 0;
      let estimatedOverageHours = 0;
      for (const period of row.periods) {
        for (const bucket of period.consumption) {
          const value = bucket.metrics.find(metric => metric.metric_name === "extra_branches_month")?.value ?? 0;
          const hours = (Date.parse(bucket.timeframe_end) - Date.parse(bucket.timeframe_start)) / 3_600_000;
          if (!Number.isFinite(value) || value < 0 || !Number.isFinite(hours) || hours <= 0) {
            throw new InventoryError("Neon consumption bucket is incomplete");
          }
          childHours += value;
          if (childAllowance !== null) estimatedOverageHours += Math.max(0, value - childAllowance * hours);
        }
      }
      const usd = childAllowance !== null && config.usdPerExtraBranchMonth != null
        ? estimatedOverageHours * config.usdPerExtraBranchMonth / estimatedHoursPerMonth : null;
      output.push({
        projectId: row.project_id, throughExclusive: new Date(through).toISOString(), childHours,
        estimatedBranchOverageUsd: usd, projectedBranchOverageUsd: mtdProjection(usd, through),
      });
    }
  }
  return output;
}
