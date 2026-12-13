import "server-only";
import { guardProductionDatabaseTarget } from "../deployment/production-database-target.ts";

// The approved Production release uses the pinned Neon project and endpoint.
// A literal false remains the operator kill switch. Missing or malformed
// deployment identity must never silently opt a preview into production.
export function forecastEnabled(env: Record<string, string | undefined> = process.env) {
  const flag = env.FORECAST_RESEARCH_ENABLED;
  if (flag !== undefined && flag !== "true") return false;
  if (env.VERCEL_ENV === "production") {
    try {
      guardProductionDatabaseTarget(env);
      return true;
    } catch {
      return false;
    }
  }
  if (env.VERCEL_ENV || flag !== "true") return false;
  try {
    return [env.DATABASE_URL, env.DATABASE_URL_UNPOOLED].every(
      (url) => !url || ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname),
    );
  } catch {
    return false;
  }
}
