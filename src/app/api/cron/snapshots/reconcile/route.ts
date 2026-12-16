// Separate daily wake after the US raw-close collection window. Same guarded
// provider-free runner, claim limits and revision/lease checks as the morning.
export { GET } from "../retry/route";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 180;
