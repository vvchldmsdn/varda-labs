import type { TenantPortfolioGroupMembershipRows } from "../../db/queries/tenant-group-reads";
import { Decimal } from "../money.ts";
import type { BetaTargetRead } from "./planning-contract";

type Identity = { accountId?: string | null; id?: string | null };

/** Use the target vector only when it covers the same, fully valued basket. */
export function trackedHoldingTargets(
  targets: BetaTargetRead | undefined, positions: readonly Identity[], complete: boolean,
): Map<string, number | null> {
  const empty = new Map<string, number | null>();
  if (!complete || targets?.state !== "ready" || targets.projection?.status !== "applied" || !targets.provenance) return empty;
  const scope = targets.provenance.scopeKey;
  const accounts = new Map<string, string>();
  for (const { id, accountId } of positions) {
    if (!id || !accountId || accounts.has(id) || (scope.startsWith("account:") && scope !== "account:" + accountId)) return empty;
    accounts.set(id, accountId);
  }
  const result = new Map<string, number | null>();
  for (const { heldIdentity, effectiveTargetPct, plannedOnly } of targets.rows) {
    if (plannedOnly) continue;
    if (!heldIdentity || result.has(heldIdentity.id) || accounts.get(heldIdentity.id) !== heldIdentity.accountId ||
        effectiveTargetPct === null || !Number.isFinite(effectiveTargetPct) || effectiveTargetPct < 0 || effectiveTargetPct > 100) return empty;
    result.set(heldIdentity.id, effectiveTargetPct);
  }
  return result.size === accounts.size ? result : empty;
}
type Scope = { key: string; label: string };
type Holding = {
  accountId: string | null; assetId: string | null;
  key: string; weight: number | null; rawValue: number | null; target: number | null;
};

export type HoldingGroupKeys = Record<string, string[]>;

// Only send matches for the already admitted, visible positions. Neither the
// owner's full membership history nor holdings from sibling accounts go to UI.
export function projectHoldingGroupKeys(
  positions: readonly Identity[], groups: readonly Scope[], memberships: TenantPortfolioGroupMembershipRows,
): HoldingGroupKeys {
  const order = new Map(groups.map((s, index) => [s.key, index]));
  function index(rows: TenantPortfolioGroupMembershipRows["accountMemberships"]) {
    const targets = new Map<string, Set<string>>();
    for (const { targetId, groupId } of rows) {
      const key = "portfolio:" + groupId;
      if (!order.has(key)) continue;
      if (!targets.has(targetId)) targets.set(targetId, new Set());
      targets.get(targetId)!.add(key);
    }
    return targets;
  }
  const accounts = index(memberships.accountMemberships);
  const assets = index(memberships.assetMemberships);
  const result: HoldingGroupKeys = {};
  for (const { accountId, id } of positions) {
    if (!accountId || !id) continue;
    const keys = new Set([...(accounts.get(accountId) ?? []), ...(assets.get(id) ?? [])]);
    if (keys.size) result[accountId + ":" + id] = [...keys].sort((a,b) => order.get(a)! - order.get(b)!);
  }
  return result;
}

/** Each chart wedge is a disjoint set. Do not silently give an overlapping
 * account to whichever saved group happened to appear first in the catalog. */
export function groupHoldings<T extends Holding>(
  rows: readonly T[], groups: readonly Scope[], membership: HoldingGroupKeys | null | undefined,
) {
  if (groups.length && !membership) return null;
  const catalog = new Map(groups.map((scope, index) => [scope.key, { scope, index }]));
  const buckets = new Map<string, { scopes: Scope[]; members: T[]; unknown: boolean; order: number }>();
  const seen = new Set<string>();
  for (const row of rows) {
    const identity = row.accountId && row.assetId ? row.accountId + ":" + row.assetId : null;
    if (identity && seen.has(identity)) return null;
    if (identity) seen.add(identity);
    const keys = identity ? membership?.[identity] ?? [] : [];
    if (keys.some(key => !catalog.has(key))) return null;
    const unknown = groups.length > 0 && !identity;
    const key = unknown ? "unknown" : JSON.stringify(keys);
    if (!buckets.has(key)) buckets.set(key, {
      scopes: keys.map(id => catalog.get(id)!.scope), members: [], unknown,
      order: keys.length === 1 ? catalog.get(keys[0])!.index : groups.length + (keys.length ? 0 : 1),
    });
    buckets.get(key)!.members.push(row);
  }
  const overlaps = new Set([...buckets.values()].flatMap(g => g.scopes.length > 1 ? g.scopes.map(s => s.key) : []));
  return [...buckets].sort(([,a],[,b]) => a.order - b.order).map(([key, group]) => {
    const { members, scopes } = group;
    const valued = members.filter(m => m.rawValue !== null && Number.isFinite(m.rawValue));
    const sum = (items: readonly T[], field: "rawValue" | "weight" | "target") =>
      !items.length || items.some(m => !Number.isFinite(m[field])) ? null
      : items.reduce((total, m) => total.add(m[field]!), Decimal.from(0)).toNumber();
    return {
      ...group, key: "group:" + key, exclusive: scopes.length === 1 && overlaps.has(scopes[0].key),
      rawValue: sum(valued, "rawValue"), weight: sum(valued, "weight"), target: sum(members, "target"),
      partial: valued.length !== members.length,
    };
  });
}

export type GroupSplitMode = "gap" | "target" | "equal";

// Read-only, hypothetical KRW allocation. A budget is never an order or a
// trade. Allocate the remaining won by largest remainder, stable on ties.
export function previewGroupSplit(
  members: readonly Pick<Holding, "rawValue" | "target">[], budget: number, mode: GroupSplitMode,
) {
  if (!members.length || !Number.isSafeInteger(budget) || budget <= 0) return null;
  const zero = Decimal.from(0);
  let weights: Decimal[];
  if (mode === "equal") weights = members.map(() => Decimal.from(1));
  else {
    if (members.some(m => m.target === null || !Number.isFinite(m.target) || m.target < 0)) return null;
    weights = members.map(m => Decimal.from(m.target!));
    if (mode === "gap") {
      if (members.some(m => m.rawValue === null || !Number.isFinite(m.rawValue) || m.rawValue < 0)) return null;
      const target = weights.reduce((a,b) => a.add(b), zero);
      if (!target.compare(0)) return null;
      const next = members.reduce((a,m) => a.add(m.rawValue!), Decimal.from(budget));
      weights = weights.map((weight, i) => {
        const gap = next.mul(weight).div(target).sub(members[i].rawValue!);
        return gap.compare(0) > 0 ? gap : zero;
      });
    }
  }
  const total = weights.reduce((a,b) => a.add(b), zero);
  if (!total.compare(0)) return null;
  const shares = weights.map(w => w.mul(budget).div(total));
  const amounts = shares.map(s => Number(s.n / s.d));
  const remaining = budget - amounts.reduce((sum, value) => sum + value, 0);
  const remainders = shares.map((s, i) => ({ index: i, fraction: s.sub(amounts[i]) }));
  for (const r of remainders.sort((a,b) => b.fraction.compare(a.fraction)).slice(0, remaining)) amounts[r.index]++;
  return amounts;
}
