import { SHARE_SCALE } from "@/lib/share-quantity";
import "server-only";
import { createHash } from "node:crypto";
import { getTenantSqlClient } from "@/db/tenant-client";
import { readReplayScope, validNativeMutation, type NativeStoredAccount, type NativeStoredEntry } from "./native-portfolio-ledger";
import { importDay, orderedFillIndices, photoImportEntries, preparePhotoTrade, validPhotoCommands, type PhotoCommand, type ReviewedPhotoTrade } from "@/lib/trade-photo-import";
import { replayNativeTrade } from "@/lib/native-ledger-replay";
import { validPhotoOperationIds } from "@/lib/trade-photo-draft";
import type { TenantContext } from "@/lib/session-resolver-contract";

type Scope = { accounts: NativeStoredAccount[]; entries: NativeStoredEntry[] };
type PlannedWrite = { operationId: string; request: string; replay: string };
const invalid = (reason: string, index?: number) => ({ status: "invalid" as const, reason, index });

// Hash the *entire ordered request*, including all original sequence fences.
// The immutable revision marker survives later corrections and deletions.
function batchReason(commands: PhotoCommand[]) {
  const canonical = commands.map((row) => Object.entries(row).sort(([a], [b]) => a.localeCompare(b)));
  // Preserve the original fingerprint for pending requests from older clients.
  const label = commands.some((command) => command.source) ? "일괄 등록한 거래" : "사진으로 확인한 거래";
  return label + " · " + createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export function planPhotoTrades(scope: Scope, commands: PhotoCommand[], now = new Date().toISOString()) {
  if (!validPhotoCommands(commands)) return invalid("invalid_request");
  const reason = batchReason(commands);
  const writes: PlannedWrite[] = [];
  let { accounts, entries } = scope;
  let size = 0;
  // Preserve original error row IDs when replaying out-of-order broker fills.
  for (const index of orderedFillIndices(commands)) {
    const command = commands[index];
    const original = scope.accounts.find((a) => a.id === command.accountId);
    if (
      !original?.state ||
      original.active === false ||
      original.state.sequence !== command.expectedSequence ||
      entries.some((e) => e.id === command.operationId || e.operationId === command.operationId)
    )
      return invalid("conflict", index);
    try {
      const row: ReviewedPhotoTrade = {
        ...command,
        key: command.operationId,
        label: "",
        priceSource: "reported",
        gross: command.gross ?? "",
        status: "review",
        fractional: !!command.orderKrw,
      };
      const mutation = preparePhotoTrade(
        row,
        { accounts, entries: photoImportEntries(entries), serverNow: now, canWrite: true, complete: true, sessionKey: "" },
        [row],
      );
      mutation.history!.reason = reason;
      if (!validNativeMutation(mutation)) return invalid("invalid_request", index);
      const changes = replayNativeTrade(accounts, entries, mutation);
      const replay = JSON.stringify(changes);
      size += Buffer.byteLength(replay);
      if (size > 14_000_000 || changes.some((c) => Buffer.byteLength(JSON.stringify(c.effective)) > 7_000_000))
        return invalid("historical_scope_too_large", index);
      writes.push({ operationId: command.operationId, request: JSON.stringify(mutation), replay });
      // Match apply_native_trade_revision's asset projection for the *next*
      // fence in this transaction. Match the numeric column scale without
      // floating point conversion. Preserve every unrelated account.
      entries = [...entries.filter((e) => !changes.some((c) => c.accountId === e.accountId)), ...changes.flatMap((c) => c.effective)];
      accounts = accounts.map((account) => {
        const change = changes.find((c) => c.accountId === account.id);
        if (!change) return account;
        const assets = account.assets.map((asset) => {
          const quantity = change.next.positions.find((p) => p.assetId === asset.id)?.quantity ?? "0";
          const [whole, fraction = ""] = quantity.split(".");
          // A pre-0077 database projects six digits. Preserve its existing batches,
          // but never round an eight-place fill to pass the comparison.
          const scale = asset.quantity.split(".")[1]?.length === 6 ? 6 : SHARE_SCALE;
          if (fraction.length > scale) throw new Error("invalid_quantity");
          return { ...asset, quantity: whole + "." + fraction.padEnd(scale, "0"), archived: quantity === "0" };
        });
        return { ...account, state: change.next, assets };
      });
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      return invalid(/^(?:[a-z_]{1,60})$/.test(code) ? code : "historical_replay_invalid", index);
    }
  }
  // An insertion can displace a previous command from its confirmed slot.
  // Validate all explicit positions against the final per-account stream.
  const effective = photoImportEntries(entries);
  for (const [index, command] of commands.entries()) {
    if (!command.afterEventId) continue;
    const ledger = effective.filter((e) => e.accountId === command.accountId);
    const position = ledger.findIndex((e) => e.operationId === command.operationId);
    const previous = ledger[position - 1];
    if (!previous || (command.afterEventId === "first" ? previous.date >= importDay(command) : previous.id !== command.afterEventId)) {
      // Point at the later row: only that editor can choose the earlier
      // queued trade as its new predecessor.
      const displacedBy = commands.findIndex((c) => c.operationId === previous?.operationId);
      return invalid("historical_order_invalid", Math.max(index, displacedBy));
    }
  }
  return { status: "planned" as const, writes };
}

async function lookup(tenant: TenantContext, commands: PhotoCommand[]) {
  return lookupPhotoOperations(
    tenant,
    commands.map((row) => row.operationId),
    batchReason(commands),
  );
}

export async function lookupPhotoOperations(tenant: TenantContext, ids: string[], expectedReason?: string) {
  if (!validPhotoOperationIds(ids)) return invalid("invalid_request");
  const owner = tenant.ownerUserId;
  const [, rows] = await getTenantSqlClient().transaction(
    (tx) => [
      tx.query("select set_config('app.current_user_id',$1,true)", [owner]),
      tx.query(
        `select distinct native_operation_id, native_data#>>'{request,history,reason}' as reason
      from event_ledger_entries where canonical_owner_user_id=$1::uuid and native_operation_id=any($2::uuid[])`,
        [owner, ids],
      ),
    ],
    { readOnly: true },
  );
  if (!rows.length) return { status: "unconfirmed" as const };
  const reason = expectedReason ?? rows[0].reason;
  return typeof reason === "string" &&
    /^(?:사진으로 확인한 거래|일괄 등록한 거래) · [a-f0-9]{64}$/.test(reason) &&
    rows.length === ids.length &&
    rows.every((r) => r.reason === reason)
    ? { status: "existing" as const }
    : invalid("conflict");
}

export async function writePhotoTrades(tenant: TenantContext, commands: PhotoCommand[], checkOnly = false) {
  if (!validPhotoCommands(commands)) return invalid("invalid_request");
  const prior = await lookup(tenant, commands);
  if (checkOnly || prior.status !== "unconfirmed") return prior;
  const ids = [...new Set(commands.map((command) => command.accountId))];
  const scope = await readReplayScope(tenant, ids);
  if (!scope) return invalid("historical_scope_too_large");
  const plan = planPhotoTrades(scope, commands);
  if (plan.status === "invalid") {
    if (plan.reason === "conflict") {
      const race = await lookup(tenant, commands);
      if (race.status === "existing") return race;
    }
    return plan;
  }
  const owner = tenant.ownerUserId;
  try {
    await getTenantSqlClient().transaction(
      (tx) => [
        tx.query(
          "select set_config('app.current_user_id',$1,true),set_config('lock_timeout','2000',true),set_config('statement_timeout','8000',true),set_config('app.trade_reliability_version','0059',true)",
          [owner],
        ),
        tx.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [`varda.portfolio_mutation.v1:${owner}`]),
        // The Neon batch transaction commits before returning to JS. Fail
        // *inside* PostgreSQL on every non-created result, rolling back all
        // preceding revisions, asset changes and snapshot repair jobs.
        ...plan.writes.map((w) =>
          tx.query(
            `select 1 / (apply_native_trade_revision($1::uuid,$2::uuid,$3::jsonb,$4::jsonb)
          is not distinct from 'created')::int as applied`,
            [owner, w.operationId, w.request, w.replay],
          ),
        ),
      ],
      { isolationLevel: "ReadCommitted" },
    );
    return { status: "created" as const };
  } catch (error) {
    if ((error as { code?: string })?.code !== "22012") throw error;
    const race = await lookup(tenant, commands);
    return race.status === "existing" ? race : invalid("conflict");
  }
}
