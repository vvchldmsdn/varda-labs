import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db/client";
import { assetPriceSnapshots as primaryPrices } from "@/db/schema";
import { boolean, date, decimal, pgSchema, text, timestamp } from "drizzle-orm/pg-core";
import { cache } from "react";

// The optional market-service view exposes only the same public price fields.
// Both the frontier and the matrix bind to it, including cache signatures.
const pairedPrices = pgSchema("cairn_market").view("simulation_prices", {
  market:text("market").notNull(), currency:text("currency").notNull(), ticker:text("ticker").notNull(),
  priceDate:date("date").notNull(), isSample:boolean("is_sample").notNull(), closePrice:decimal("close_price").notNull(),
  source:text("source"), providerSymbol:text("provider_symbol"), providerExchange:text("provider_exchange"),
  fetchedAt:timestamp("fetched_at",{withTimezone:true}), adjustedClosePrice:decimal("adjusted_close_price"),
  adjustedCloseBasis:text("adjusted_close_basis"), adjustedCloseProvider:text("adjusted_close_provider"),
  adjustedCloseSource:text("adjusted_close_source"), adjustedCloseFetchedAt:timestamp("adjusted_close_fetched_at",{withTimezone:true}),
}).existing();
export type ResearchPriceSource = typeof primaryPrices | typeof pairedPrices;

export const researchPriceSource = cache(async () => {
  const {rows} = await db.execute(sql`select to_regclass('cairn_market.simulation_prices') is not null as installed`);
  return rows[0]?.installed === true ? pairedPrices : primaryPrices;
});
