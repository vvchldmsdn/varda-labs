import { Decimal } from "../money.ts";

type Flow = { date: string; amountKrw: string };
type Daily = [day: number, amount: Decimal];
type Term = { day: number; amount: number };
type XirrResult =
  | { status: "ready"; logRate: number }
  | { status: "insufficient_data" | "multiple_roots" | "no_solution" | "unresolved" };

// Bound parsing, recursion and total discounted terms independently of host speed.
const MAX_FLOWS = 50_000;
const MAX_DERIVATIVES = 32;
const MAX_TERM_VISITS = 6_000_000;
const MAX_BISECTIONS = 128;
const ZERO = Decimal.from(0);

function dailyAmounts(flows: readonly Flow[]): Daily[] | null {
  const amounts = new Map<number, Decimal>();
  for (const { date, amountKrw } of flows) {
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        typeof amountKrw !== "string" || amountKrw.length > 100) return null;
    const at = Date.parse(date + "T00:00:00Z");
    if (!Number.isFinite(at) || new Date(at).toISOString().slice(0, 10) !== date) return null;
    const day = at / 86_400_000;
    amounts.set(day, (amounts.get(day) ?? ZERO).add(amountKrw));
  }
  return [...amounts].filter(([, amount]) => amount.compare(ZERO) !== 0).sort(([a], [b]) => a - b);
}

// Let z = (1+r)^(-1/365), P(z) = sum c[t] z^t, t = 0..N. Orient the
// first flow negative and last positive. By summation by parts, these
// prefix/suffix signs make P(z)/z^N increasing on (0,1] and P increasing
// on [1,infinity). This exact certificate also works for long histories
// with many small distributions interleaved with purchases.
function provesUnique(rows: Daily[]) {
  const [first, initial] = rows[0];
  const [last, terminal] = rows[rows.length - 1];
  const direction = -initial.compare(ZERO);
  if (terminal.compare(ZERO) !== direction) return false;
  let prefix = ZERO, suffix = ZERO;
  for (let i = 0; i < rows.length - 1; i++) {
    const [a, start] = rows[i], [b, end] = rows[rows.length - 1 - i];
    prefix = prefix.add(start.mul(last - a));
    suffix = suffix.add(end.mul(b - first));
    if (direction * prefix.compare(ZERO) > 0 || direction * suffix.compare(ZERO) < 0) return false;
  }
  return true;
}

// The exponential scale keeps every discount factor <= 1 even for losses.
// Near par, start with the exact net cash flow to retain small differences.
function relativeNpv(terms: Term[], logRate: number, net?: number) {
  const first = terms[0].day, last = terms[terms.length - 1].day;
  const offset = logRate < 0 ? last : first;
  const nearPar = net !== undefined && Math.abs(logRate) * (last - first) / 365 < 0.5;
  let sum = nearPar ? net : 0, compensation = 0, size = 0;
  for (const { day, amount } of terms) {
    const exponent = (offset - day) * logRate / 365;
    const factor = nearPar ? Math.expm1(exponent) : Math.exp(exponent);
    const value = amount * factor - compensation;
    const next = sum + value;
    compensation = (next - sum) - value;
    sum = next;
    size += Math.abs(amount) * (nearPar ? factor + 1 : factor);
  }
  return sum / size;
}

function bisect(npv: (x: number) => number, a: number, b: number, left: number) {
  for (let i = 0; i < MAX_BISECTIONS; i++) {
    const x = a < 0 && b > 0 ? 0 : (a + b) / 2;
    const residual = npv(x);
    if (residual === 0 || x === a || x === b || b - a <= 1e-15 * Math.max(1e-12, Math.abs(x))) {
      if (Math.abs(residual) > 1e-10) throw Error("xirr_residual");
      return x;
    }
    if (Math.sign(residual) === Math.sign(left)) a = x;
    else b = x;
  }
  throw Error("xirr_iterations");
}

function isolateRoots(rows: Daily[]) {
  let remaining = MAX_TERM_VISITS;
  function solve(terms: Term[], depth: number): number[] {
    const first = terms[0], last = terms[terms.length - 1];
    let changes = 0, pivot = 0, total = Math.abs(first.amount);
    for (let i = 1; i < terms.length; i++) {
      total += Math.abs(terms[i].amount);
      if (Math.sign(terms[i - 1].amount) !== Math.sign(terms[i].amount)) {
        if (!changes) pivot = i - 1;
        changes++;
      }
    }
    if (!changes) return [];
    const net = depth === 0 ? rows.reduce((sum, [, value]) => sum.add(value), ZERO).toNumber() : undefined;
    const npv = (x: number) => {
      remaining -= terms.length;
      if (remaining < 0) throw Error("xirr_work_limit");
      const value = relativeNpv(terms, x, net);
      if (!Number.isFinite(value)) throw Error("xirr_overflow");
      return value;
    };

    // At each tail the nearest endpoint dominates all other terms combined.
    const tail = (value: number) => 365 * (Math.log(2 * total) - Math.log(Math.abs(value)));
    const low = -tail(last.amount) / (last.day - terms[terms.length - 2].day);
    const high = tail(first.amount) / (terms[1].day - first.day);
    let stationary: number[] = [];
    if (changes > 1 && !(depth === 0 && provesUnique(rows))) {
      if (depth + changes - 1 > MAX_DERIVATIVES) throw Error("xirr_complexity");
      // Divide out the exponential at the first sign change, then differentiate.
      // The resulting coefficients have one fewer sign change. Its roots split
      // the normalized sum into monotone intervals without a guess or grid.
      const origin = terms[pivot].day;
      const derivative = terms.filter((_, i) => i !== pivot).map(({ day, amount }) => ({
        day, amount: amount * ((origin - day) / (last.day - first.day)),
      }));
      stationary = solve(derivative, depth + 1);
    }
    const bounds = [low, ...stationary.filter(x => low < x && x < high), high];
    const roots: number[] = [];
    let left = npv(low);
    for (let i = 1; i < bounds.length; i++) {
      const right = npv(bounds[i]);
      // A near-tangent extremum could hide a pair of roots or a repeated root.
      if (Math.abs(right) < 1e-12) throw Error("xirr_ambiguous");
      if (Math.sign(left) !== Math.sign(right)) {
        roots.push(bisect(npv, bounds[i - 1], bounds[i], left));
      }
      left = right;
    }
    return roots;
  }
  return solve(rows.map(([day, amount]) => ({ day, amount: amount.toNumber() })), 0);
}

// Test the actual published percentage too. Conversion back from a value
// very close to -100% can lose meaningful digits even for an accurate root.
export function verifiesXirr(flows: readonly Flow[], logRate: number): boolean {
  const rows = dailyAmounts(flows);
  if (!rows || !Number.isFinite(logRate)) return false;
  const terms = rows.map(([day,amount]) => ({day,amount:amount.toNumber()}));
  return terms.length > 1 && Math.abs(relativeNpv(terms,logRate)) <= 1e-10;
}

/** Signed KRW flows. The caller applies period policy to the annual log(1+r). */
export function solveXirr(flows: readonly Flow[]): XirrResult {
  if (flows.length > MAX_FLOWS) return { status: "unresolved" };
  let rows: Daily[] | null;
  try {
    rows = dailyAmounts(flows);
  } catch {
    return { status: "insufficient_data" };
  }
  if (!rows || !rows.some(([, v]) => v.compare(ZERO) > 0) || !rows.some(([, v]) => v.compare(ZERO) < 0)) {
    return { status: "insufficient_data" };
  }
  try {
    const roots = isolateRoots(rows);
    if (!roots.length) return { status: "no_solution" };
    if (roots.length > 1) return { status: "multiple_roots" };
    return { status: "ready", logRate: roots[0] };
  } catch {
    return { status: "unresolved" };
  }
}
