import { randomUUID } from "node:crypto";
import { DEFAULT_BRANCH } from "./neon-lifecycle-policy.mjs";

const safeId = value => typeof value === "string" && /^[a-z0-9_-]+$/i.test(value);
const validTime = value => typeof value === "string" && Number.isFinite(Date.parse(value));
const sha = value => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const lists = (rows, key) => Array.isArray(rows) && rows.every(row => safeId(row?.[key])) &&
  new Set(rows.map(row => row[key])).size === rows.length;
const ids = values => Array.isArray(values) && values.every(safeId) && new Set(values).size === values.length;

export function validatePolicy(policy) {
  if (policy?.version !== 1 || !lists(policy.projects, "id") || !lists(policy.vercelProjects, "id") || !Array.isArray(policy.records)) {
    throw new Error("Invalid lifecycle configuration");
  }
  for (const project of policy.projects) {
    if (![project.productionBranches, project.protectedBranches, project.retainedBranches].every(ids) ||
        (project.protectedNames !== undefined && (!Array.isArray(project.protectedNames) ||
          project.protectedNames.some(name => typeof name !== "string" || !name.trim()))) ||
        (project.scratchParentId != null && (!safeId(project.scratchParentId) ||
          !project.protectedBranches.includes(project.scratchParentId) || project.productionBranches.length || project.retainedBranches.length)) ||
        (project.includedBranches != null && (!Number.isInteger(project.includedBranches) || project.includedBranches < 1)) ||
        (project.usdPerExtraBranchMonth != null && (!Number.isFinite(project.usdPerExtraBranchMonth) || project.usdPerExtraBranchMonth < 0))) {
      throw new Error("Invalid Neon project safeguards or pricing");
    }
  }
  for (const project of policy.vercelProjects) {
    if ((project.teamId != null && !safeId(project.teamId)) ||
        (project.requiredAliases !== undefined && (!Array.isArray(project.requiredAliases) ||
          !project.requiredAliases.length || project.requiredAliases.some(host => typeof host !== "string" || !/^[a-z0-9.-]+$/i.test(host)))) ||
        !["vercel-managed", "neon-managed", "manual", "unverified"].includes(project.integration) ||
        (project.integration !== "unverified" && (typeof project.productionBranch !== "string" || !project.productionBranch ||
          !/^sha256:[a-f0-9]{64}$/.test(project.envFingerprint)))) {
      throw new Error("Invalid Vercel project configuration");
    }
  }
  const seen = new Set();
  for (const record of policy.records) {
    const key = record && record.projectId + "/" + record.branchId;
    if (!record || !safeId(record.branchId) || seen.has(key) || !safeId(record.parentId) ||
        !policy.projects.some(project => project.id === record.projectId) ||
        typeof record.branchName !== "string" || !record.branchName ||
        !safeId(record.creationSource) || !validTime(record.createdAt) || !validTime(record.reviewedAt) ||
        record.disposable !== true || !safeId(record.evidence) || !Number.isSafeInteger(record.writtenBytes) || record.writtenBytes < 0) {
      throw new Error("Invalid or duplicate branch provenance record");
    }
    if (record.origin === "preview") {
      if (!Number.isInteger(record.pr) || record.pr < 1 || !sha(record.headSha) || typeof record.gitRef !== "string" ||
          !record.gitRef || record.gitRef === DEFAULT_BRANCH || !ids(record.deploymentIds) || !record.deploymentIds.length ||
          !policy.vercelProjects.some(project => project.id === record.vercelProjectId)) {
        throw new Error("Invalid Preview mapping");
      }
    } else if (record.origin !== "temporary" || record.isolated !== true || !validTime(record.endedAt)) {
      throw new Error("Invalid temporary branch evidence");
    }
    seen.add(key);
  }
  return policy;
}

const hoursByPurpose = { automation: 4, check: 24, feature: 72, integration: 168 };

export function scratchPlan(inventory, projectId, purpose, now = Date.now()) {
  const project = inventory.policy.projects.find(row => row.id === projectId);
  const parent = inventory.branches.find(row => row.projectId === projectId && row.id === project?.scratchParentId);
  if (!inventory.complete || !parent || parent.expiresAt || parent.state !== "ready" ||
      inventory.references.production.has(projectId + "/" + parent.id) ||
      [...inventory.references.production, ...inventory.references.retained].some(ref => ref.startsWith(projectId + "/"))) {
    throw new Error("Isolated scratch template not verified");
  }
  const hours = Object.hasOwn(hoursByPurpose, purpose) ? hoursByPurpose[purpose] : null;
  if (!hours) throw new Error("Unknown scratch purpose");
  const expiresAt = new Date(now + hours * 3600_000).toISOString().replace(/\.\d{3}Z$/, "Z");
  return {
    projectId, purpose, expiresAt,
    body: {
      branch: { name: "cairn-scratch-" + purpose + "-" + randomUUID(), parent_id: parent.id, init_source: "parent-schema", expires_at: expiresAt },
      endpoints: [{ type: "read_write" }],
    },
  };
}
