import { parseSaleExclusionKeys } from "../additional-contribution-sale-exclusions.ts";

export const WORKSPACE_RETURN_MARKER = "cairn_workspace_return";
export const WORKSPACE_RETURN_SECONDS = 15 * 60;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const scope = /^(?:all|(?:account|portfolio):[0-9a-f-]{36})$/;
const currency = /^(?:KRW|USD)$/;
const amount = /^\d{1,16}(?:\.\d{1,2})?$/;
const percentage = /^-?\d*(?:\.\d*)?$/;
const trade = { accountId: uuid, assetId: uuid, action: /^(?:buy|sell|cost_basis)$/, currency };
const investment = { scope, currency, from: /^beta$/, amount };
const comparison = { ...investment, horizon: /^(?:10|30|90)$/, pricePct: percentage, fxPct: percentage };
const destinations = new Map<string, Record<string, RegExp>>([
  ["/portfolio/ledger", trade],
  ["/portfolio/trades/import", { ...trade, frontend: /^beta$/ }],
  ["/beta/portfolio/ledger", { ...trade, scope, mode: /^domain$/, _betaRead: uuid, cashAmountKrw: /^\d{1,16}$/ }],
  ["/additional-contribution/compare", comparison],
  ["/additional-contribution/tracking", { ...comparison, effectId: uuid, scenarioScope: scope, scenarioCurrency: currency }],
  ["/additional-contribution/plan", { ...investment, fundingCurrency: currency, useCash: /^[01]$/ }],
]);

function validRows(value: string) {
  if (value.length > 8000) return false;
  try {
    const rows: unknown = JSON.parse(value);
    return Array.isArray(rows) && rows.length <= 100 && rows.every(row =>
      Array.isArray(row) && row.length === 2 &&
      typeof row[0] === "string" && /^[\w:.-]{1,160}$/.test(row[0]) &&
      typeof row[1] === "string" && row[1].length <= 24 && percentage.test(row[1]));
  } catch { return false; }
}

/** Only the six read/form destinations that currently initiate sign-in.
 * No arbitrary URL, callback, preview flag or mutation can be carried. */
export function parseWorkspaceReturn(raw: unknown) {
  if (typeof raw !== "string" || raw.length > 16000 || /[\\\s\p{Cc}]/u.test(raw)) return null;
  const path = raw.split(/[?#]/, 1)[0];
  const fields = destinations.get(path);
  if (!fields) return null;
  const url = new URL(raw, "https://cairn.invalid");
  if (url.hash && !(path === "/beta/portfolio/ledger" && url.hash === "#trade-ledger")) return null;
  const params = url.searchParams;
  if (params.size > 48 || (params.has("assetId") && !params.has("accountId"))) return null;
  const seen = new Set<string>();
  for (const [key, value] of params) {
    if (path === "/additional-contribution/plan" && key === "excludeSell") continue;
    if (seen.has(key)) return null;
    seen.add(key);
    if (key === "scenarioRows" && (path === "/additional-contribution/compare" || path === "/additional-contribution/tracking")) {
      if (!validRows(value)) return null;
    } else if (value.length > 64 || !Object.hasOwn(fields, key) || !fields[key].test(value)) return null;
  }
  if (!parseSaleExclusionKeys(params.getAll("excludeSell")).ok) return null;
  if (params.has("scenarioScope") && params.get("scenarioScope") !== params.get("scope")) return null;
  if (params.has("scenarioCurrency") && params.get("scenarioCurrency") !== params.get("currency")) return null;
  const query = params.toString();
  return {
    href: path + (query ? "?" + query : "") + url.hash,
    scope: params.get("scope") ?? "all",
    accountId: params.get("accountId"),
  };
}
