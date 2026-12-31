import { createHash } from "node:crypto";

const SHA256_PATTERN = /^sha256:[0-9a-f]{64}$/;
const NEON_ENDPOINT_PATTERN = /^ep-[a-z0-9-]+$/;

export const NEON_DATABASE_TARGET_PINNING = Object.freeze({
  expectedNeonIntegrationProjectSha256:
    "sha256:715beb5ee1546f662b876ab7af2ca37da852332bcbc3d93863e95be4d9952a87",
  productionEndpointSha256:
    "sha256:e47003b830425b835f435c9149931906a1e3df40307b7462a222755a923981a2",
});

export const PREVIEW_DATABASE_TARGET_GUARD_POLICY = Object.freeze({
  policyId: "preview_database_target_operational_guard_v2",
  expectedNeonIntegrationProjectSha256:
    NEON_DATABASE_TARGET_PINNING.expectedNeonIntegrationProjectSha256,
  productionEndpointSha256:
    NEON_DATABASE_TARGET_PINNING.productionEndpointSha256,
  latestReviewedMigration: Object.freeze({
    tag: "0078_personal_forecasts", createdAt: 1798675200000,
    sha256: "1076070472f9fb0b693aba2bb9abcb8802fd7160cc78729b01675b821b56dc5d",
  }),
  reviewedMigrationLedger: Object.freeze({
    entryCount: 79,
    sha256: "sha256:d2bee0d98690db8cec22abe644b8b60e74c2d4eed43f485b4a243e1743db5ae6",
  }),
  // Older preview branches can install only the reviewed pending suffix.
  allowedPendingMigrations: Object.freeze([
    Object.freeze({tag:"0068_reviewed_archived_asset_identity",createdAt:1795651200000,sha256:"f7939adf0459c4a8c50ef8eeb3f607eb1c869f1a521ae1baa3e21448fd67dba1"}),
    Object.freeze({tag:"0069_reviewed_identity_native_rebuy",createdAt:1795737600000,sha256:"e79a81616941affe60929bbb8dbfe1c1c50121abe23e4f6267f21312f8ab895b"}),
    Object.freeze({tag:"0070_account_realized_profit_reviews",createdAt:1795824000000,sha256:"e47394a3c3ce4ebc9eb9b63b05389287fc52b648c2d235e8128e39717cdcac6b"}),
    Object.freeze({tag:"0071_contribution_buy_holds",createdAt:1795910400000,sha256:"dd40dd7da0b016583a13dd11418f2cb18bf01c43a2d88eec2d67a644196dc868"}),
    Object.freeze({tag:"0072_native_trade_commands",createdAt:1795996800000,sha256:"204a61d34135714d16962eba84b06794177c255fe28352f44b0a0db8a6d387b6"}),
    Object.freeze({tag:"0073_holdings_cutoff_boundary",createdAt:1796083200000,sha256:"1ed314b1a80308118d84d666981d060859f886a7b74b997885588992d911ce59"}),
    Object.freeze({tag:"0074_forecast_research",createdAt:1797120000000,sha256:"5c741d7567046bb4c46f2cf9d296c5e1c63c35f916315af5224ad184b4b665f8"}),
    Object.freeze({tag:"0075_member_closure",createdAt:1797206400000,sha256:"684833731796699719b61d804c70dc9cc1dbb2b425b22e219d847de1c8299fd1"}),
    Object.freeze({tag:"0076_opening_balance",createdAt:1797292800000,sha256:"c3a8c38ec9cdabc5712498702100b8553febf7a5a35c1f7ead4b399357843b52"}),
    Object.freeze({tag:"0077_native_quantity_precision",createdAt:1797379200000,sha256:"475985efb93ac85dc20c38cb76e26a5bae95ec8b01ce96e983c61b5345958484"}),
    Object.freeze({tag:"0078_personal_forecasts",createdAt:1798675200000,sha256:"1076070472f9fb0b693aba2bb9abcb8802fd7160cc78729b01675b821b56dc5d"}),
  ]),
});

export type PreviewDatabaseTargetGuardEnvironment = {
  [key: string]: string | undefined;
  VERCEL_ENV?: string;
  DATABASE_URL?: string;
  DATABASE_URL_UNPOOLED?: string;
  NEON_PROJECT_ID?: string;
};

export type PreviewDatabaseTargetGuard = {
  policyId: typeof PREVIEW_DATABASE_TARGET_GUARD_POLICY.policyId;
  status: "operational_guard_passed";
  integrationProjectFingerprint: string;
  endpointFingerprint: string;
  targetFingerprint: string;
  endpointProjectBinding: "external_vercel_neon_integration_control";
};

export type PreviewDatabaseTargetGuardPolicy = {
  policyId: typeof PREVIEW_DATABASE_TARGET_GUARD_POLICY.policyId;
  expectedNeonIntegrationProjectSha256: string;
  productionEndpointSha256: string;
};

export function guardPreviewDatabaseTarget(
  env: PreviewDatabaseTargetGuardEnvironment,
  policy: PreviewDatabaseTargetGuardPolicy =
    PREVIEW_DATABASE_TARGET_GUARD_POLICY,
): PreviewDatabaseTargetGuard {
  if (env.VERCEL_ENV !== "preview") {
    throw new Error(
      "Preview database operational guard requires VERCEL_ENV=preview.",
    );
  }

  const databaseUrl = requiredValue(env.DATABASE_URL, "DATABASE_URL");
  const unpooledDatabaseUrl = requiredValue(
    env.DATABASE_URL_UNPOOLED,
    "DATABASE_URL_UNPOOLED",
  );
  const neonProjectId = requiredValue(
    env.NEON_PROJECT_ID,
    "NEON_PROJECT_ID",
  );
  assertSha256(
    policy.expectedNeonIntegrationProjectSha256,
    "expected integration project fingerprint",
  );
  assertSha256(
    policy.productionEndpointSha256,
    "production endpoint fingerprint",
  );

  const pooled = parseNeonDatabaseUrl(databaseUrl);
  const unpooled = parseNeonDatabaseUrl(unpooledDatabaseUrl);

  if (
    pooled.endpointId !== unpooled.endpointId ||
    pooled.username !== unpooled.username ||
    pooled.password !== unpooled.password ||
    pooled.databaseName !== unpooled.databaseName
  ) {
    throw new Error(
      "Preview pooled and unpooled database URLs do not identify one database target.",
    );
  }

  const integrationProjectFingerprint = sha256Fingerprint(neonProjectId);
  if (
    integrationProjectFingerprint !==
    policy.expectedNeonIntegrationProjectSha256
  ) {
    throw new Error(
      "Preview NEON_PROJECT_ID does not match the pinned Vercel-Neon integration configuration.",
    );
  }

  const endpointFingerprint = sha256Fingerprint(pooled.endpointId);
  if (endpointFingerprint === policy.productionEndpointSha256) {
    throw new Error(
      "Preview database resolves to the pinned Production Neon endpoint.",
    );
  }

  return {
    policyId: policy.policyId,
    status: "operational_guard_passed",
    integrationProjectFingerprint,
    endpointFingerprint,
    targetFingerprint: sha256Fingerprint(
      JSON.stringify({
        policyId: policy.policyId,
        integrationProjectFingerprint,
        endpointFingerprint,
        username: pooled.username,
        databaseName: pooled.databaseName,
      }),
    ),
    endpointProjectBinding: "external_vercel_neon_integration_control",
  };
}

export function sha256Fingerprint(value: string) {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

export function parseNeonDatabaseUrl(rawUrl: string) {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Preview database URL is not a valid URL.");
  }

  if (!["postgres:", "postgresql:"].includes(parsed.protocol)) {
    throw new Error("Preview database URL must use a PostgreSQL protocol.");
  }
  if (!parsed.hostname.endsWith(".neon.tech")) {
    throw new Error("Preview database URL is not a Neon endpoint.");
  }

  const endpointId = parsed.hostname
    .split(".")[0]
    .replace(/-pooler$/, "");
  if (!NEON_ENDPOINT_PATTERN.test(endpointId)) {
    throw new Error("Preview database URL has an invalid Neon endpoint.");
  }

  const databaseName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
  if (!parsed.username || !parsed.password || !databaseName) {
    throw new Error("Preview database URL is missing connection identity.");
  }

  return {
    endpointId,
    username: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    databaseName,
  };
}

function requiredValue(value: string | undefined, name: string) {
  const normalized = value?.trim();
  if (!normalized) {
    throw new Error(`${name} is required for the Preview database guard.`);
  }
  return normalized;
}

function assertSha256(value: string, label: string) {
  if (!SHA256_PATTERN.test(value)) {
    throw new Error(`${label} must be a canonical SHA-256 fingerprint.`);
  }
}
