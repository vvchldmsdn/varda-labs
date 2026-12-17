import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";

// The mock writer has no native revisions. Recover the bound description
// from the real SQL expression, matching the zero-revision SQL fallback.
export function captureSnapshotWrite(values) {
  return (Array.isArray(values) ? values : [values]).map(row => {
    if (!row.description || typeof row.description === "string") return row;
    const { sql, params } = new PgDialect().sqlToQuery(row.description);
    assert.match(sql, /stamp\.description \|\| '; native_revision='/);
    assert.equal(typeof params.at(-1), "string");
    return { ...row, description: params.at(-1) + "; native_revision=0" };
  });
}
