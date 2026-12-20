import { Decimal } from "../money.ts";
import { nativeTradeServiceDate, type NativeEvent } from "../native-portfolio-ledger.ts";

type Fill = Extract<NativeEvent, {type:"buy" | "sell"}>;
type Link = {
  eventId: string; at: string; assetId: string; quantity: string; originalUnit: string;
  source: "broker_statement"; reviewedDate: string; evidenceHash: string; correctedUnit?: string;
};

// Only an operator-verified link on the approved close can connect a later
// ledger entry. Never infer identity from nearby dates or rounded amounts.
export function statementExecution(event: Fill, link: unknown, date: string, hash: string) {
  const proof = link as Link | undefined;
  if (!proof || proof.source !== "broker_statement" || !event.id || proof.eventId !== event.id || proof.assetId !== event.assetId ||
      proof.quantity !== event.quantity || proof.at !== event.at || event.dateEvidence ||
      proof.reviewedDate !== date || proof.evidenceHash !== hash || !/^[a-f0-9]{64}$/.test(hash) ||
      event.type !== "buy" || event.currency !== "USD" ||
      proof.originalUnit !== (event.executionUnitPrice?.amount ?? event.price) ||
      !Number.isFinite(Date.parse(event.at)) ||
      Date.parse(date) + 86400000 !== Date.parse(nativeTradeServiceDate(Date.parse(event.at)))) return null;
  if (proof.correctedUnit === undefined) return event;
  // A quote supplement cannot change the USD cent consideration, booked
  // KRW principal, quantity, sale basis or actual settlement.
  if (!event.executionUnitPrice || event.price || event.executionTotal || event.settlement?.currency !== "KRW" ||
      event.reportedFxRate || event.fractionalOrder?.reportedFxRate || event.executionGrossKrw ||
      typeof proof.correctedUnit !== "string" || !/^\d{1,12}(?:\.\d{1,12})?$/.test(proof.correctedUnit)) return null;
  const cents = (unit:string) => Decimal.from(event.quantity).mul(unit).minor("USD","nearest");
  if (cents(proof.originalUnit) <= BigInt(0) || cents(proof.correctedUnit) !== cents(proof.originalUnit)) return null;
  return {...event, executionUnitPrice:{...event.executionUnitPrice,amount:proof.correctedUnit}};
}
