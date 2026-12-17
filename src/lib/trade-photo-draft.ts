import { validPhotoCommands, type PhotoCommand, type ReviewedPhotoTrade } from "./trade-photo-import.ts";
import { TRADE_BATCH_LIMIT } from "./trade-csv.ts";
import { photoEvidenceKeys } from "./trade-photo.ts";
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export const photoDraftKey = (owner: string) => (/^[a-f0-9]{64}$/.test(owner) ? `cairn:trade-photo:v1:${owner}` : null);
const fields = [
  "key",
  "operationId",
  "accountId",
  "assetId",
  "afterEventId",
  "label",
  "side",
  "date",
  "quantity",
  "price",
  "currency",
  "gross",
  "priceSource",
  "verified",
  "status",
] as const;
function clean(row: ReviewedPhotoTrade): ReviewedPhotoTrade {
  return {
    ...Object.fromEntries(fields.map((key) => [key, row[key]])),
    ...Object.fromEntries([...photoEvidenceKeys, "fee" as const, "tax" as const, "chargeCurrency" as const]
      .filter(key => row[key] !== undefined).map(key => [key, row[key]])),
    ...(row.fractional ? { fractional: true, orderKrw: row.orderKrw ?? "" } : {}),
    ...(row.manual ? { manual: true } : {}),
    ...(row.source === "manual" ? { source: "manual", manual: true } : {}),
    ...(row.source === "csv" ? {
      source: "csv", csvLine: row.csvLine, time: row.time,
    } : {}),
  } as ReviewedPhotoTrade;
}
export function readPhotoDraft(store: Store | null, owner: string, now = Date.now()): { rows: ReviewedPhotoTrade[]; active: string } | null {
  const key = photoDraftKey(owner);
  if (!key || !store) return null;
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    const d = raw.length <= 100_000 ? JSON.parse(raw) : null;
    const validRow = (r: ReviewedPhotoTrade) =>
      r &&
      fields.every((k) => (k === "verified" ? typeof r[k] === "boolean" : typeof r[k] === "string" && r[k].length <= 200)) &&
      (r.fractional === undefined || (r.fractional === true && typeof r.orderKrw === "string" && r.orderKrw.length <= 24)) &&
      (r.manual === undefined || r.manual === true) &&
      photoEvidenceKeys.every(key => r[key] === undefined || (typeof r[key] === "string" && r[key].length <= 30)) &&
      [r.fee, r.tax].every((v) => v === undefined || (typeof v === "string" && v.length <= 24)) &&
      (r.chargeCurrency === undefined || ["", "KRW", "USD"].includes(r.chargeCurrency)) &&
      (r.source === undefined || r.source === "manual" || (r.source === "csv" &&
        (r.csvLine === undefined || (Number.isSafeInteger(r.csvLine) && r.csvLine > 0)) &&
        (r.time === undefined || (typeof r.time === "string" && r.time.length <= 24)))) &&
      /^[0-9a-f-]{36}$/i.test(r.operationId) &&
      ["buy", "sell"].includes(r.side) &&
      ["USD", "KRW", ""].includes(r.currency) &&
      ["review", "saved", "excluded"].includes(r.status) &&
      ["reported", "derived", "missing"].includes(r.priceSource);
    if (
      d?.version !== 1 ||
      !Number.isFinite(d.at) ||
      now < d.at ||
      now - d.at >= 86400000 ||
      !Array.isArray(d.rows) ||
      d.rows.length > TRADE_BATCH_LIMIT ||
      !d.rows.every(validRow) ||
      new Set(d.rows.map((r: ReviewedPhotoTrade) => r.key)).size !== d.rows.length ||
      new Set(d.rows.map((r: ReviewedPhotoTrade) => r.operationId)).size !== d.rows.length
    ) {
      store.removeItem(key);
      return null;
    }
    return { rows: d.rows.map(clean), active: d.rows.some((r: ReviewedPhotoTrade) => r.key === d.active) ? d.active : (d.rows[0]?.key ?? "") };
  } catch {
    return null;
  }
}
/** Persist only review fields, never image bytes, object URLs or raw OCR text. */
export function savePhotoDraft(store: Store | null, owner: string, rows: ReviewedPhotoTrade[], active: string, now = Date.now()) {
  const key = photoDraftKey(owner);
  if (!store || !key) return false;
  try {
    if (!rows.length) {
      store.removeItem(key);
      return true;
    }
    const value = JSON.stringify({ version: 1, at: now, rows: rows.map(clean), active });
    if (!readPhotoDraft({ getItem: () => value, removeItem: () => {}, setItem: () => {} }, owner, now)) return false;
    store.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export type ExpiredPhotoBatch = { operationIds: string[] };
export function validPhotoOperationIds(ids: unknown): ids is string[] {
  return (
    Array.isArray(ids) &&
    ids.length > 0 &&
    ids.length <= TRADE_BATCH_LIMIT &&
    ids.every((id) => typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) &&
    new Set(ids).size === ids.length
  );
}

// Scrub financial fields after 24 hours but retain the operation fence until
// the owner has checked the outcome. No image or raw OCR ever enters it.
export function photoRecovery(storage: Store, owner: string) {
  const prefix = photoDraftKey(owner);
  if (!prefix) throw new Error("recovery_storage_unavailable");
  const key = prefix + ":pending";
  function read(): PhotoCommand[] | ExpiredPhotoBatch | null {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const saved = raw.length <= 32768 ? JSON.parse(raw) : null;
    if (validPhotoOperationIds(saved?.operationIds)) return { operationIds: saved.operationIds };
    if (!saved || !Number.isSafeInteger(saved.at) || !validPhotoCommands(saved.commands)) throw new Error("recovery_storage_unavailable");
    if (Date.now() - saved.at >= 86400000 || saved.at > Date.now()) {
      const expired = { operationIds: (saved.commands as PhotoCommand[]).map((c) => c.operationId) };
      const scrubbed = JSON.stringify(expired);
      storage.setItem(key, scrubbed);
      if (storage.getItem(key) !== scrubbed) throw new Error("recovery_storage_unavailable");
      return expired;
    }
    return saved.commands;
  }
  return {
    read,
    pending(): PhotoCommand[] | null {
      const saved = read();
      if (saved && !Array.isArray(saved)) throw new Error("recovery_expired");
      return saved;
    },
    remember(commands: PhotoCommand[]) {
      const raw = JSON.stringify({ commands, at: Date.now() });
      if (storage.getItem(key)) throw new Error("recovery_pending");
      if (raw.length > 32768) throw new Error("recovery_storage_unavailable");
      storage.setItem(key, raw);
      if (storage.getItem(key) !== raw) throw new Error("recovery_storage_unavailable");
    },
    forget() {
      storage.removeItem(key);
    },
  };
}

// Called while holding the same subject Web Lock as the manual form. Once
// the payload expires, only lookup or an explicit cancellation is allowed.
export async function resolveExpiredPhotoBatch(
  recovery: ReturnType<typeof photoRecovery>,
  expired: ExpiredPhotoBatch,
  lookup: (operationIds: string[]) => Promise<"existing" | "unconfirmed">,
  cancel?: (operationId: string) => Promise<"committed" | "cancelled">,
) {
  const check = () => {
    const current = recovery.read();
    if (!current || Array.isArray(current) || JSON.stringify(current.operationIds) !== JSON.stringify(expired.operationIds))
      throw new Error("recovery_pending");
  };
  check();
  let status: "existing" | "unconfirmed" | "cancelled" = await lookup(expired.operationIds);
  if (status === "unconfirmed" && cancel) {
    check();
    // A single cancelled member fences the entire atomic transaction. The
    // cancellation takes the same database owner lock as every revision.
    const result = await cancel(expired.operationIds[0]);
    status = result === "cancelled" ? "cancelled" : await lookup(expired.operationIds);
  }
  if (status === "existing" || status === "cancelled") {
    check();
    recovery.forget();
  }
  return status;
}
