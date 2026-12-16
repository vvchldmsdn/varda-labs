import { WORKSPACE_RETURN_MARKER } from "../auth/workspace-return.ts";
import { financialDraftKeys, GUEST_HANDOFF } from "../financial-draft-storage.ts";
import { clearPlanReturnCookies } from "../auth/plan-return.ts";

export type DraftKeys = { ledger: string; holding?: string; allocation?: string; display?: string };
const channelName = "cairn:clear-private-data";
const epochKey = channelName + ":epoch";
const namespace = /^[a-f0-9]{64}$/;
function validKeys(data: unknown): data is DraftKeys {
  if (!data || typeof data !== "object" || !("ledger" in data)) return false;
  const keys = data as DraftKeys;
  return typeof keys.ledger === "string" && namespace.test(keys.ledger) &&
    [keys.allocation, keys.holding, keys.display].every(key => key === undefined || (typeof key === "string" && namespace.test(key)));
}

export function signOutScope(displayed: DraftKeys | undefined, current: unknown) {
  if (!validKeys(current)) return { keys: displayed ?? { ledger: "" }, changed: !!displayed, complete: false };
  if (displayed && displayed.ledger !== current.ledger) return { keys: displayed, changed: true, complete: false };
  return { keys: { ...displayed, ...current }, changed: false, complete: !!current.holding && !!current.allocation };
}
// Reuse the receiver so a logout does not reload its own confirmation screen.
let receiver: BroadcastChannel | undefined;
let lastEpoch: string | null = null;

export function removeMemberDrafts(storage: Storage, keys: DraftKeys, deleting = true) {
  // Storage can contain drafts for different logins. Do not clear the origin
  // or erase a second person's pending-operation recovery log.
  const financial = financialDraftKeys(keys.ledger);
  const prefixes = keys.holding ? [
    "cairn:holding-draft:v1:" + keys.holding, "cairn:holding-draft:v2:" + keys.holding,
    "cairn:target-draft:" + keys.holding, "cairn:opening:" + keys.holding,
  ] : [];
  // A pending operation must still be reconciled after signing back in.
  if (keys.ledger) {
    prefixes.push("cairn:trade-entry:v1:" + keys.ledger, "cairn:trade-photo:v1:" + keys.ledger);
    if (deleting) prefixes.push("cairn:pending-trade:v1:" + keys.ledger);
  }
  const allocationPrefix = keys.allocation && 'cairn:user-allocation:["' + keys.allocation + '",';
  if (keys.holding) prefixes.push("cairn:order-capabilities:v2:" + keys.holding);
  const priorOrders = keys.display && 'cairn:order-capabilities:v1:["' + keys.display + '",';
  let complete = true;
  for (let index = storage.length - 1; index >= 0; index--) {
    try {
      const key = storage.key(index);
      if (!deleting && keys.ledger && key && (key === "cairn:pending-trade:v1:" + keys.ledger ||
          key === "cairn:trade-photo:v1:" + keys.ledger + ":pending")) {
        // Same recovery shape as an expired draft. Allow status lookup but no replay of private inputs.
        const raw = storage.getItem(key);
        if (!raw) continue;
        const pending = JSON.parse(raw);
        const receipt = key.endsWith(":pending")
          ? { operationIds: pending.operationIds ?? pending.commands.map((command: { operationId: string }) => command.operationId) }
          : { sessionKey: keys.ledger, operationId: pending.operationId ?? pending.mutation.operationId, savedAt: pending.savedAt, expired: true };
        const text = JSON.stringify(receipt);
        storage.setItem(key, text);
        if (storage.getItem(key) !== text) complete = false;
        continue;
      }
      if (key && ((priorOrders && key.startsWith(priorOrders)) || (allocationPrefix && key.startsWith(allocationPrefix)) || key === WORKSPACE_RETURN_MARKER || key === GUEST_HANDOFF || financial.has(key) || key === "cairn:nav-folded" || key.startsWith("cairn:public-user-allocation:") ||
          prefixes.some(prefix => key === prefix || key.startsWith(prefix + ":")))) {
        storage.removeItem(key);
        if (storage.getItem?.(key) != null) complete = false;
      }
    } catch { complete = false; }
  }
  return complete;
}

// A suspended tab may lose both event transports. Keep only salted matches
// for its own sessionStorage keys, never a reusable account identifier.
async function tag(epoch: string, value: string) {
  const bytes = new TextEncoder().encode(epoch + ":" + value);
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2,"0")).join("");
}

type Closure = {epoch: string; tags: (string | null)[]; deleting: boolean};

// A frozen tab can miss more than one sign-out. Bound the journal, keep
// deletion semantics for each entry and never persist the draft keys.
function closures(raw: string | null): Closure[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return [parsed, ...(Array.isArray(parsed.previous) ? parsed.previous.slice(0, 15) : [])]
      .filter(item => typeof item?.epoch === "string" && /^[0-9a-f-]{36}$/.test(item.epoch)
        && Array.isArray(item.tags) && item.tags.length === 3
        && item.tags.every((key: unknown) => key === null || (typeof key === "string" && namespace.test(key)))
        && typeof item.deleting === "boolean")
      .map(({epoch, tags, deleting}) => ({epoch, tags, deleting}));
  } catch { return []; }
}

async function closureMarker(keys: DraftKeys, deleting: boolean) {
  const epoch = crypto.randomUUID();
  const tags = await Promise.all([keys.ledger, keys.holding, keys.allocation].map(key => key ? tag(epoch, key) : null));
  const previous = closures(window.localStorage.getItem(epochKey)).slice(0, 15);
  return JSON.stringify({ epoch, tags, deleting, previous });
}

async function resumeCleanup(raw: string) {
  const entries = closures(raw);
  if (!entries.length) return false;
  const seen = closures(lastEpoch)[0]?.epoch;
  const until = entries.findIndex(item => item.epoch === seen);
  const missed = until < 0 ? entries : entries.slice(0, until);
  const namespaces = new Set<string>();
  for (let i = 0; i < window.sessionStorage.length; i++) {
    const key = window.sessionStorage.key(i);
    const id = key?.startsWith("cairn:") && key.match(/[a-f0-9]{64}/)?.[0];
    if (id) namespaces.add(id);
  }
  let complete = true;
  for (const {epoch, tags, deleting} of missed.reverse()) {
    const keys: DraftKeys = {ledger:""};
    for (const id of namespaces) {
      const digest = await tag(epoch, id);
      if (tags[0] === digest) keys.ledger = id;
      if (tags[1] === digest) keys.holding = id;
      if (tags[2] === digest) keys.allocation = id;
    }
    if (!removeMemberDrafts(window.sessionStorage, keys, deleting)) complete = false;
  }
  return complete;
}

export async function clearMemberData(keys: DraftKeys, broadcast = true, deleting = true) {
  window.dispatchEvent(new Event(channelName));
  let complete = true;
  for (const name of ["sessionStorage","localStorage"] as const) {
    try { if (!removeMemberDrafts(window[name],keys,deleting)) complete = false; } catch { complete = false; }
  }
  try {
    document.cookie = WORKSPACE_RETURN_MARKER + "=; Path=/auth/session; Max-Age=0; SameSite=Lax";
    for (const cookie of clearPlanReturnCookies(location.protocol === "https:")) document.cookie = cookie;
  } catch { complete = false; }
  if (!broadcast) return complete;
  const data = { ...keys, deleting };
  try {
    const marker = await closureMarker(keys, deleting);
    lastEpoch = marker;
    window.localStorage.setItem(epochKey, marker);
  } catch { complete = false; }
  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = receiver ?? new BroadcastChannel(channelName);
      // Opaque draft namespaces only. No session credential or financial data.
      channel.postMessage(data);
      if (channel !== receiver) channel.close();
    } catch { /* The storage event is the fallback transport. */ }
  }
  return complete;
}

export function watchMemberClosure() {
  let exiting = false;
  const exit = async (cleanup: () => Promise<boolean>) => {
    if (exiting) return;
    exiting = true;
    if (document.body) document.body.inert = true;
    window.dispatchEvent(new Event(channelName));
    const cleaned = await cleanup().catch(() => false);
    window.location.replace(cleaned ? "/auth/sign-in" : "/auth/sign-in?cleanup=pending");
  };
  const receive = (data: { deleting?: boolean } & DraftKeys) => {
    if (!data || typeof data.deleting !== "boolean") return;
    if (data.ledger === "" && !data.deleting) {
      void exit(async () => removeMemberDrafts(window.sessionStorage, {ledger:""}, false));
    } else if (validKeys(data)) {
      void exit(async () => removeMemberDrafts(window.sessionStorage, data, data.deleting));
    }
  };
  const storage = (event: StorageEvent) => {
    const marker = event.newValue;
    if (event.key === epochKey && marker && marker !== lastEpoch) void exit(() => resumeCleanup(marker));
  };
  const resume = () => {
    if (document.visibilityState === "hidden") return;
    try {
      const epoch = window.localStorage.getItem(epochKey);
      if (epoch && epoch !== lastEpoch) void exit(() => resumeCleanup(epoch));
    } catch { /* Storage blocked. The live channel may still deliver. */ }
  };
  try { lastEpoch = window.localStorage.getItem(epochKey); } catch { lastEpoch = null; }
  window.addEventListener("storage", storage);
  window.addEventListener("pageshow", resume);
  document.addEventListener("visibilitychange", resume);
  let channel: BroadcastChannel | undefined;
  try {
    channel = new BroadcastChannel(channelName);
    receiver = channel;
    channel.onmessage = event => receive(event.data);
  } catch { /* Storage events also work without BroadcastChannel. */ }
  return () => {
    window.removeEventListener("storage", storage);
    window.removeEventListener("pageshow", resume);
    document.removeEventListener("visibilitychange", resume);
    if (receiver === channel) receiver = undefined;
    channel?.close();
  };
}
