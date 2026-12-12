import {buildPrivateOwnerRawHistory} from './simulation-private-owner-raw-history.ts';
import {isRiskDate,shiftRiskDate} from './portfolio-risk-calendar.ts';
import {simulationExpectedServiceDates} from './simulation-market-calendar.ts';

type Inputs = Parameters<typeof buildPrivateOwnerRawHistory>[0];
type Interval = { from: string; to: string; steps: number };

/** Diagnostics use only the rows already read. Never splice around a gap, run
 * research on a shorter interval, or retry the DB for a different end date. */
export function simulationHistoryCoverage(input: Inputs, requested: ReturnType<typeof buildPrivateOwnerRawHistory>) {
 const required = requested.requestedReturnStepCount;
 const dates = requested.requestedServiceDates;
 const calendar = dates.length ? "supported" :
   isRiskDate(input.requestedEndServiceDate) && simulationExpectedServiceDates(
    [...new Set(input.instruments.filter(r=>r.classification==="listed_instrument" && r.weightBps>0).map(r=>r.market))],
    input.requestedEndServiceDate, input.requestedEndServiceDate).length ? "insufficient" : "unavailable";
 if (requested.status === "ready") {
  return {calendar, common: {from: dates[0], to: dates[dates.length - 1], steps: required}, verifiedEndServiceDate: null};
 }
 const markets = [...new Set(input.instruments.filter(row => row.classification === "listed_instrument" && row.weightBps > 0).map(row => row.market))];
 const expected = simulationExpectedServiceDates(markets, input.sourceDateFrom ?? "", input.requestedEndServiceDate);
 // One extra alignment over the bounded scan replaces up to 30 full rebuilds.
 const matrix = expected.length > 1 ? buildPrivateOwnerRawHistory({
   ...input, requestedEndServiceDate: expected[expected.length - 1], returnStepCount: expected.length - 1,
 }).matrix : null;
 let common: Interval | null = null;
 let runFrom = "", steps = 0;
 let verifiedEndServiceDate: string | null = null;
 for (const row of matrix?.matrix ?? []) {
  if (!row.cells.length || row.cells.some(cell => cell.value === null)) { steps = 0; continue; }
  if (!steps) runFrom = row.previousServiceDate;
  steps++;
  if (!common || steps >= common.steps) common = {from:runFrom,to:row.serviceDate,steps};
  if (steps >= required && row.serviceDate < input.requestedEndServiceDate) verifiedEndServiceDate = row.serviceDate;
 }
 return {calendar, common, verifiedEndServiceDate};
}
/** Suggest a verified window; never changes an explicit or default requested end. */
export function findVerifiedHistoricalWindow(input:Parameters<typeof buildPrivateOwnerRawHistory>[0]):string|null {
 if(!isRiskDate(input.requestedEndServiceDate))return null;
 for(let offset=1;offset<=30;offset++){
  const requestedEndServiceDate=shiftRiskDate(input.requestedEndServiceDate,-offset);
  const result=buildPrivateOwnerRawHistory({...input,requireAdjusted:true,requestedEndServiceDate});
  if(result.status==='ready'&&result.matrix?.status==='ready')return requestedEndServiceDate;
 }
 return null;
}
