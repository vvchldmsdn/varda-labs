import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { NEON_DATABASE_TARGET_PINNING } from "../src/lib/deployment/preview-database-target.ts";
import { api, deleteClient, inventoryReader } from "./lib/neon-lifecycle-inventory.mjs";
import { scratchPlan, validatePolicy } from "./lib/neon-lifecycle-config.mjs";
import { DEFAULT_BRANCH, REPOSITORY, runLifecycle } from "./lib/neon-lifecycle-policy.mjs";

const env = process.env;
const basePath = new URL("../", import.meta.url);
const policyFile = new URL("docs/neon-branch-lifecycle.json", basePath);
const outputDir = new URL("output/neon-lifecycle/", basePath);

async function saveReport(report) {
  await mkdir(outputDir, { recursive: true });
  await writeFile(new URL("report.json", outputDir), JSON.stringify(report, null, 2) + "\n");
  const counts = {};
  for (const row of report.branches) counts[row.state] = (counts[row.state] ?? 0) + 1;
  const lines = [
    "## Cairn Neon branch lifecycle", "",
    "- Mode: " + report.mode,
    "- Verification complete: " + (report.complete ? "yes" : "no"),
    "- GitHub branches: " + report.github.branches,
    "- Neon branches: " + (report.checks.neon === "ok" ? report.branches.length : "unavailable"),
    ...Object.entries(report.checks).map(([source, status]) => "- " + source + ": " + status),
    ...Object.entries(counts).map(([state, count]) => "- " + state + ": " + count),
    ...(report.knownExtraBranchEstimateOverBudget ? ["- Known branch-only monthly estimate meets or exceeds $5."] : []),
    ...(report.projects.some(project => project.aboveTarget) ? ["- At least one project has more than 8 branches."] : []),
    ...Object.entries(Object.groupBy(report.actions, action => action.status + (action.reason ? " / " + action.reason : "")))
      .map(([status, actions]) => "- " + status + ": " + actions.length),
  ];
  const summary = lines.join("\n") + "\n";
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, summary);
  console.log(summary);
}

async function main() {
  const { values } = parseArgs({ options: {
    mode: { type: "string", default: "DRY_RUN" }, limit: { type: "string" },
    config: { type: "string" }, scratch: { type: "string" }, purpose: { type: "string" },
    "create-scratch": { type: "boolean" }, usage: { type: "boolean" },
  } });
  const policy = validatePolicy(JSON.parse(await readFile(values.config ?? policyFile, "utf8")));
  const apply = values.mode === "APPLY";
  const trusted = env.GITHUB_ACTIONS === "true" && env.GITHUB_REPOSITORY === REPOSITORY &&
    env.GITHUB_REF === "refs/heads/" + DEFAULT_BRANCH && /^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? "") &&
    env.GITHUB_WORKFLOW_REF === REPOSITORY + "/.github/workflows/neon-branch-lifecycle.yml@refs/heads/" + DEFAULT_BRANCH &&
    ["workflow_dispatch", "schedule"].includes(env.GITHUB_EVENT_NAME);
  const enabled = trusted && env.NEON_LIFECYCLE_APPLY_ENABLED === "1" && !!env.NEON_LIFECYCLE_DELETE_TOKEN && !values.config &&
    (env.GITHUB_EVENT_NAME !== "schedule" || env.NEON_LIFECYCLE_SCHEDULE_APPLY === "1") &&
    ![env.NEON_LIFECYCLE_READ_TOKEN, env.NEON_LIFECYCLE_MCP_READ_TOKEN,
      env.VERCEL_LIFECYCLE_READ_TOKEN, env.VERCEL_LIFECYCLE_OAUTH_READ_TOKEN].includes(env.NEON_LIFECYCLE_DELETE_TOKEN);
  if (apply && !enabled) throw new Error("APPLY disabled or outside the trusted workflow");
  if (apply) {
    const check = api("https://console.neon.tech/api/v2/", { token: env.NEON_LIFECYCLE_DELETE_TOKEN });
    for (const project of policy.projects) {
      const { data } = await check("projects/" + encodeURIComponent(project.id));
      if (data?.project?.id !== project.id) throw new Error("Delete credential project mismatch");
    }
  }
  const inventory = inventoryReader({
    policy, env, productionPins: NEON_DATABASE_TARGET_PINNING, includeUsage: values.usage && !apply,
    expectedHead: apply ? env.GITHUB_SHA : undefined,
  });
  if (values.scratch) {
    if (values.mode !== "DRY_RUN") throw new Error("Scratch uses its own explicit creation control");
    const plan = scratchPlan(await inventory(), values.scratch, values.purpose);
    if (!values["create-scratch"]) {
      console.log(JSON.stringify({ projectId: plan.projectId, purpose: plan.purpose, expiresAt: plan.expiresAt }));
      return;
    }
    if (values.config || env.NEON_LIFECYCLE_ALLOW_SCRATCH !== "1" || !env.NEON_LIFECYCLE_CREATE_TOKEN) {
      throw new Error("Scratch creation is disabled");
    }
    const call = api("https://console.neon.tech/api/v2/", { token: env.NEON_LIFECYCLE_CREATE_TOKEN });
    const { data } = await call("projects/" + encodeURIComponent(plan.projectId) + "/branches", { method: "POST", body: plan.body });
    if (!data?.branch?.id || data.branch.parent_id !== plan.body.branch.parent_id ||
        Date.parse(data.branch.expires_at) !== Date.parse(plan.expiresAt)) {
      throw new Error("Scratch creation returned unexpected metadata. Check the provider before retrying.");
    }
    console.log(JSON.stringify({ projectId: plan.projectId, branchId: data.branch.id, expiresAt: plan.expiresAt }));
    return;
  }
  if (values["create-scratch"] || values.purpose) throw new Error("Scratch project is required");
  const report = await runLifecycle({
    mode: values.mode, inventory, enabled,
    limit: values.limit == null ? undefined : Number(values.limit),
    remove: apply ? deleteClient(env.NEON_LIFECYCLE_DELETE_TOKEN) : undefined,
  });
  await saveReport(report);
  if (!report.complete || report.actions.some(action => action.status === "halted")) process.exitCode = 1;
}

main().catch(() => {
  // Provider errors and malformed config may contain credentials. Only normalized report checks are emitted.
  console.error("Lifecycle stopped. Check mode, trusted configuration and provider permissions.");
  process.exitCode = 1;
});
