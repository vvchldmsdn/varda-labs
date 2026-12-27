import "server-only";

import { and, desc, inArray, isNull, lte, or } from "drizzle-orm";
import { cache } from "react";
import { db } from "@/db/client";
import { type assets, livePriceQuotes } from "@/db/schema";
import { RECENT_FX_OBSERVATION_LIMIT } from "@/lib/market-data/current-valuation-fx";
import { normalizeTicker, uniqueStrings } from "@/lib/portfolio-math";
import { loadUsablePortfolioFxRows } from "./portfolio-fx-rates";
import { loadPortfolioOpeningFx } from "./portfolio-opening-fx";

// React scopes these market observations to one server render. The initial
// dashboard and structure receive the same Date object. A subsequent policy
// check has a new clock and must observe any intervening price or FX update.
export const readPortfolioFx = cache((asOf: Date, includeHistory: boolean) =>
  loadUsablePortfolioFxRows(RECENT_FX_OBSERVATION_LIMIT, { asOf, includeHistory }),
);
export const readPortfolioOpeningFx = cache(loadPortfolioOpeningFx);

type Asset = typeof assets.$inferSelect;

/** Preserve the holding and cost if a refresh replaced its mark after the
 * cutoff. Undated imported/manual marks keep their existing admission rules. */
export function pinPortfolioMarks(rows: Asset[], cutoff?: Date): Asset[] {
  if (!cutoff) return rows;
  return rows.map(asset => {
    if ((asset.priceFetchedAt && asset.priceFetchedAt > cutoff) ||
        (asset.priceAsOf && asset.priceAsOf > cutoff)) {
      return { ...asset, currentPrice: null, priceSource: null, priceFetchedAt: null,
        priceAsOf: null, priceStatus: "pending" };
    }
    return asset;
  });
}

/** The investment subset can differ from the dashboard's ticker set. Share
 * only identical searches, including their row cap and quotation cutoff. */
export async function readPortfolioQuotes(
  rows: readonly Asset[],
  cutoff?: Date,
  order: "dashboard" | "structure" = "structure",
) {
  const tickers = uniqueStrings(rows.map(row => normalizeTicker(row.ticker))
    .filter((ticker): ticker is string => Boolean(ticker)));
  if (!tickers.length) return [];
  return cutoff && order === "structure"
    ? readInitialQuotes(cutoff, JSON.stringify(tickers.sort()))
    : loadQuotes(tickers, cutoff, order);
}

const readInitialQuotes = cache((cutoff: Date, tickers: string) =>
  loadQuotes(JSON.parse(tickers), cutoff, "structure"),
);

async function loadQuotes(tickers: string[], cutoff: Date | undefined, order: "dashboard" | "structure") {
  const rows = await db.select().from(livePriceQuotes)
    .where(and(
      inArray(livePriceQuotes.ticker, tickers),
      cutoff && lte(livePriceQuotes.fetchedAt, cutoff),
      cutoff && or(isNull(livePriceQuotes.priceAsOf), lte(livePriceQuotes.priceAsOf, cutoff)),
    ))
    .orderBy(desc(livePriceQuotes.fetchedAt), ...(order === "structure"
      ? [desc(livePriceQuotes.priceAsOf), desc(livePriceQuotes.updatedAt)] : []))
    .limit(Math.max(100, tickers.length * 4));
  return cutoff ? rows.filter(row => !(row.fetchedAt > cutoff || (row.priceAsOf && row.priceAsOf > cutoff))) : rows;
}
