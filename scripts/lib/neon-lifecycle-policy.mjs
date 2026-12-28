export const REPOSITORY = "vvchldmsdn/varda-labs";
export const DEFAULT_BRANCH = "master";
export const GRACE_HOURS = 48;
export const MAX_DELETE = 3;
const HOUR = 3_600_000;

const instant = value => typeof value === "string" ? Date.parse(value) : NaN;
const refKey = (projectId, branchId) => projectId + "/" + branchId;
const result = (state, reason) => ({ state, reason });

export function classifyBranch(branch, inventory, now) {
  const { policy, github, vercel, references } = inventory;
  const key = refKey(branch.projectId, branch.id);
  const project = policy.projects.find(project => project.id === branch.projectId);
  const record = policy.records.find(record => refKey(record.projectId, record.branchId) === key);
  if (branch.default || branch.protected || !branch.parentId || references.production.has(key) ||
      project?.protectedBranches.includes(branch.id) || project?.productionBranches.includes(branch.id)) {
    return result("PROTECTED", "production_default_or_protected");
  }
  if (inventory.branches.some(child => child.projectId === branch.projectId && child.parentId === branch.id)) {
    return result("PROTECTED", "parent_branch");
  }
  if (references.retained.has(key)) return result("PROTECTED", "retained_environment");
  // A name can veto deletion but is never evidence that a branch is disposable.
  const previewRef = branch.name?.startsWith("preview/") ? branch.name.slice(8) : null;
  if (project?.protectedNames?.includes(branch.name)) return result("PROTECTED", "reserved_environment_name");
  if (record?.origin === "temporary" && (previewRef || branch.providerGitRef || branch.creationSource === "vercel")) {
    return result("REVIEW_REQUIRED", "temporary_scope_unverified");
  }
  if (record?.origin === "preview" && previewRef && previewRef !== record.gitRef) {
    return result("REVIEW_REQUIRED", "preview_ref_changed");
  }
  if (!project || !record) {
    const refs = [branch.providerGitRef, previewRef].filter(Boolean);
    if (vercel.some(item => item.deployments.some(d => refs.includes(d.gitRef)))) {
      return result("ACTIVE", "linked_deployment");
    }
    if (github.pulls.some(pr => pr.head.repo?.full_name === REPOSITORY &&
        refs.includes(pr.head.ref) && pr.state === "open")) return result("ACTIVE", "open_pr");
    if (instant(branch.expiresAt) <= now) return result("REVIEW_REQUIRED", "expired_without_verified_origin");
    if (branch.providerGitRef && !github.branches.some(head => head.name === branch.providerGitRef)) {
      return result("REVIEW_REQUIRED", "git_ref_missing_without_verified_origin");
    }
    return result("REVIEW_REQUIRED", "origin_or_project_unverified");
  }
  if (record.parentId !== branch.parentId || instant(record.createdAt) !== instant(branch.createdAt) ||
      record.creationSource !== branch.creationSource ||
      !Number.isSafeInteger(branch.writtenBytes) || record.writtenBytes !== branch.writtenBytes ||
      record.branchName !== branch.name || record.disposable !== true || !record.evidence ||
      !Number.isFinite(instant(record.reviewedAt)) || instant(record.reviewedAt) > now ||
      instant(record.reviewedAt) < instant(branch.createdAt)) {
    return result("REVIEW_REQUIRED", "creation_or_data_evidence_unverified");
  }
  if (!["ready", "archived"].includes(branch.state) || branch.computeStates.some(state => state !== "idle" && state !== "suspended")) {
    return result("ACTIVE", "branch_or_compute_busy");
  }
  let endedAt = instant(record.endedAt);
  let deployments = [];
  if (record.origin === "preview") {
    if (branch.providerGitRef && branch.providerGitRef !== record.gitRef) return result("REVIEW_REQUIRED", "provider_ref_changed");
    const matchingPulls = github.pulls.filter(pr => pr.head.repo?.full_name === REPOSITORY && pr.head.ref === record.gitRef);
    if (matchingPulls.some(pr => pr.state === "open")) return result("ACTIVE", "open_pr");
    const pr = matchingPulls.find(pr => pr.number === record.pr);
    if (!pr || pr.base.ref !== DEFAULT_BRANCH || pr.state !== "closed" || pr.head.sha !== record.headSha) {
      return result("REVIEW_REQUIRED", "pr_mapping_unverified");
    }
    if (!Number.isFinite(instant(pr.merged_at))) return result("ACTIVE", "unmerged_pr");
    const head = github.branches.find(item => item.name === record.gitRef);
    if (head && (head.protected || head.commit.sha !== record.headSha || !pr.merged_at)) {
      return result("ACTIVE", "git_branch_retained_or_changed");
    }
    const linkedProject = vercel.find(item => item.id === record.vercelProjectId);
    if (!linkedProject || !record.deploymentIds.length) return result("REVIEW_REQUIRED", "deployment_mapping_unverified");
    deployments = linkedProject.deployments.filter(item => item.gitRef === record.gitRef || record.deploymentIds.includes(item.id));
    // A new deployment for the same ref must be accounted for, including failed builds.
    if (deployments.some(item => !record.deploymentIds.includes(item.id) || item.gitRef !== record.gitRef)) {
      return result("ACTIVE", "new_or_mismatched_deployment");
    }
    if (vercel.some(item => item.deployments.some(deploy =>
      deploy.target !== "production" && (!deploy.gitRef || (item.id !== record.vercelProjectId && deploy.gitRef === record.gitRef))) ||
      item.aliases.some(alias => record.deploymentIds.includes(alias.deploymentId)))) {
      return result("ACTIVE", "alias_or_unmapped_deployment");
    }
    if (deployments.some(item => !item.retired)) return result("ACTIVE", "retained_deployment");
    const closingTimes = matchingPulls.map(item => instant(item.closed_at));
    if (!closingTimes.every(Number.isFinite)) return result("REVIEW_REQUIRED", "pr_end_unverified");
    endedAt = Math.max(...closingTimes, ...deployments.map(item => item.createdAt), ...(Number.isFinite(endedAt) ? [endedAt] : []));
  } else if (record.origin !== "temporary" || !record.isolated || !project.scratchParentId ||
      project.scratchParentId !== branch.parentId || !Number.isFinite(endedAt)) {
    return result("REVIEW_REQUIRED", "temporary_scope_unverified");
  }
  if (!Number.isFinite(endedAt) || endedAt > now) return result("REVIEW_REQUIRED", "end_time_unverified");
  const evidenceTime = instant(record.reviewedAt);
  const activity = branch.lastActiveAt ? instant(branch.lastActiveAt) : 0;
  if (evidenceTime < endedAt || !Number.isFinite(instant(branch.updatedAt)) || !Number.isFinite(activity) ||
      Math.max(instant(branch.updatedAt), activity) > evidenceTime) {
    return result("REVIEW_REQUIRED", "changed_since_data_review");
  }
  if (now - endedAt < GRACE_HOURS * HOUR) return result("ACTIVE", "grace_period");
  if (!inventory.complete) return result("REVIEW_REQUIRED", "inventory_incomplete");
  return {
    ...result("DELETE_CANDIDATE", "verified_disposable_and_unreferenced"),
    endedAt: new Date(endedAt).toISOString(),
    pr: record.pr,
    deploymentIds: record.deploymentIds,
  };
}

export function mtdProjection(accruedUsd, now) {
  if (!Number.isFinite(accruedUsd) || accruedUsd < 0) return null;
  const time = new Date(now);
  const start = Date.UTC(time.getUTCFullYear(), time.getUTCMonth(), 1);
  const end = Date.UTC(time.getUTCFullYear(), time.getUTCMonth() + 1, 1);
  return now > start ? accruedUsd * (end - start) / (now - start) : null;
}

export function makeReport(inventory, now) {
  const branches = inventory.branches.map(branch => ({
    ...branch, neonState: branch.state, ...classifyBranch(branch, inventory, now),
  }));
  const projects = inventory.projects.map(project => {
    const pricing = inventory.policy.projects.find(entry => entry.id === project.id);
    const rows = branches.filter(branch => branch.projectId === project.id);
    const candidates = rows.filter(branch => branch.state === "DELETE_CANDIDATE");
    const knownPricing = Number.isInteger(pricing?.includedBranches) && pricing.includedBranches >= 1 &&
      Number.isFinite(pricing.usdPerExtraBranchMonth) && pricing.usdPerExtraBranchMonth >= 0;
    const extra = knownPricing ? Math.max(0, rows.length - pricing.includedBranches) : null;
    const savings = extra === null ? null : Math.min(extra, candidates.length) * pricing.usdPerExtraBranchMonth;
    return {
      ...project, branchCount: rows.length, aboveTarget: rows.length > 8, extra,
      currentExtraBranchUsdPerMonth: extra === null ? null : extra * pricing.usdPerExtraBranchMonth,
      estimatedSavingsUsdPerMonth: savings, estimatedSavingsUsdPerYear: savings === null ? null : savings * 12,
      candidateCount: candidates.length,
    };
  });
  const total = projects.reduce((sum, project) => sum + (project.currentExtraBranchUsdPerMonth ?? 0), 0);
  return {
    observedAt: new Date(now).toISOString(), complete: inventory.complete, checks: inventory.checks,
    knownExtraBranchEstimateOverBudget: total >= 5, projects, branches,
    github: {
      defaultBranch: inventory.github.repo?.default_branch ?? null,
      deleteBranchOnMerge: inventory.github.repo?.delete_branch_on_merge ?? null,
      branches: inventory.github.branches.length, pulls: inventory.github.pulls.length,
    },
    vercel: inventory.vercel.map(project => ({
      id: project.id, productionBranch: project.productionBranch, environmentCount: project.environmentCount,
      envFingerprint: project.envFingerprint, deployments: project.deployments.length, aliases: project.aliases.length,
      deploymentInventory: project.deployments, aliasInventory: project.aliases,
    })),
    organizations: inventory.organizations ?? [],
    usage: inventory.usage ?? null,
  };
}

export async function runLifecycle({ mode = "DRY_RUN", inventory, remove, now = Date.now, enabled = false, limit = MAX_DELETE }) {
  if (!["AUDIT", "DRY_RUN", "APPLY"].includes(mode)) throw new Error("Invalid lifecycle mode");
  if (mode === "APPLY" && !enabled) throw new Error("APPLY is disabled");
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_DELETE) throw new Error("Invalid delete limit");
  const initial = await inventory();
  const report = { mode, ...makeReport(initial, now()), actions: [] };
  const candidates = report.branches.filter(branch => branch.state === "DELETE_CANDIDATE")
    .sort((a, b) => a.endedAt.localeCompare(b.endedAt) || refKey(a.projectId, a.id).localeCompare(refKey(b.projectId, b.id)));
  if (mode === "AUDIT" || !initial.complete || !candidates.length) return report;
  const drySnapshot = mode === "DRY_RUN" ? await inventory() : null;
  let attempts = 0;
  for (const branch of candidates) {
    const { id, projectId } = branch;
    const log = (status, reason) => report.actions.push({ projectId, id, status, reason });
    if (mode === "APPLY" && attempts >= limit) {
      log("skipped", "limit");
      continue;
    }
    let latest;
    try {
      latest = drySnapshot ?? await inventory();
    } catch {
      log("halted", "inventory_error");
      break;
    }
    if (!latest.complete) {
      log("halted", "inventory_incomplete");
      break;
    }
    const current = latest.branches.find(item => item.projectId === projectId && item.id === id);
    if (!current) {
      log("skipped", "already_absent");
      continue;
    }
    const check = classifyBranch(current, latest, now());
    if (check.state !== "DELETE_CANDIDATE") {
      log("skipped", check.reason);
      continue;
    }
    if (mode === "DRY_RUN") {
      log("would_delete", check.reason);
      continue;
    }
    attempts++;
    try {
      const operation = await remove(projectId, id);
      log(operation === "absent" ? "skipped" : "delete_accepted", operation === "absent" ? "already_absent" : null);
    } catch {
      log("halted", "delete_failed_or_unknown");
      break;
    }
  }
  return report;
}
