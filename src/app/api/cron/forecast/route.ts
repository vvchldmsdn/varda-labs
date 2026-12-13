import { handleForecast } from "./handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 180;

export function GET(request: Request) {
  return handleForecast(request, false);
}

export const POST = GET;
