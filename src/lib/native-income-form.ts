import { type NativeIncome, validIncomeEvent } from "./native-income.ts";
import type { NativeLedgerRecord } from "./native-ledger-records.ts";
import type { Currency } from "./money.ts";

type Draft = Record<string, string>;

export function receiptEvent(fields: Draft, at: string, currency: Currency, amount: string) {
  const kind = fields.incomeKind || "dividend";
  if (kind !== "dividend" && kind !== "distribution" && kind !== "fee" && kind !== "tax") throw new Error("invalid_income");
  const cost = kind === "fee" || kind === "tax";
  const income: NativeIncome = { kind, paidOn: fields.paidOn };
  if (fields.incomeSource === "photo" && (!fields.incomeReplaces || fields.incomeVoid === "yes")) {
    income.source = "photo";
    if (fields.photoConfirmed === "yes") income.photoReviewed = true;
  }
  if (cost && fields.separateExpense === "yes") income.separateExpense = true;
  for (const key of ["withholding","gross","otherDeduction","actualKrw","reportedFxRate","broker","reference","reinvestmentId"] as const) {
    const value = fields[key]?.trim();
    if (value) income[key] = value;
  }
  if (fields.incomeReplaces) income.replaces = fields.incomeReplaces;
  if (fields.incomeVoid === "yes") income.void = true;
  if (fields.separatePayment === "yes") income.separatePayment = true;
  const event = {
    type: cost ? "fee" : "dividend", at, currency, amount, cashTracking: "excluded", income,
    ...(fields.assetId ? {assetId:fields.assetId} : {}),
  } as const;
  if (!validIncomeEvent(event)) throw new Error("invalid_income");
  return event;
}

export function correctionReceipt(record: NativeLedgerRecord, intent?: "void"): Draft {
  const {income, amounts:[payment]} = record;
  if (!income || !payment || payment.kind !== "amount") throw new Error("invalid_income");
  const draft: Draft = {
    currency: payment.currency, amount: payment.amount, assetId: record.assetId ?? "",
    incomeKind: income.kind, paidOn: income.paidOn, incomeSource: income.source ?? "manual",
    incomeReplaces: record.id, incomeVoid: intent === "void" ? "yes" : "",
    originalAmount: payment.amount, originalCurrency: payment.currency, originalPaidOn: income.paidOn,
    originalKind: income.kind,
    separateExpense: intent==="void" && income.separateExpense ? "yes" : "",
    photoConfirmed: intent==="void" && income.photoReviewed ? "yes" : "",
  };
  for (const key of ["withholding","gross","otherDeduction","actualKrw","reportedFxRate","broker","reference","reinvestmentId"] as const)
    if (income[key] !== undefined) draft[key] = income[key];
  return draft;
}

export function editReceipt(fields: Draft, name: string, value: string): Draft {
  const next: Draft = {...fields, [name]:value};
  if (name !== "photoConfirmed" && name !== "separatePayment" && name !== "separateExpense") {
    delete next.separatePayment;
    delete next.photoConfirmed;
    delete next.separateExpense;
  }
  if (name === "incomeKind" && ["fee","tax"].includes(value)) delete next.incomeSource;
  if (name === "currency" || name === "incomeKind" && ["fee","tax"].includes(value) !== ["fee","tax"].includes(fields.incomeKind)) {
    for (const key of ["amount","withholding","gross","otherDeduction","reinvestmentId","actualKrw","reportedFxRate"]) delete next[key];
  }
  if (name === "paidOn" || name === "amount") delete next.actualKrw;
  if (name === "paidOn") { delete next.reportedFxRate; delete next.reinvestmentId; }
  return next;
}
