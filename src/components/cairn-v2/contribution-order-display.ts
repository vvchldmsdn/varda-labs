import type { SizedContributionOrder } from "@/lib/additional-contribution-order-sizing";
import { displayOrderNativeAmount, type ContributionOrderBasis } from "@/lib/cairn-v2/contribution-order-plan";
import type { buildContributionOrderResult } from "@/lib/cairn-v2/contribution-order-result";
import { moneyFromMinor } from "@/lib/money";

type Quote = ContributionOrderBasis["rows"][number];
type Translate = (ko: string, en: string) => string;

export function settlementCashNotes(wallets: ReturnType<typeof buildContributionOrderResult>["settlementRemainders"], t: Translate) {
  return wallets.flatMap(wallet => {
    const amount = (minor: number) => {
      const value = displayOrderNativeAmount(minor, wallet.currency);
      return wallet.currency === "USD" ? "$" + value : t(value + "원", "₩" + value);
    };
    return [
      wallet.bMinor > 0 && {key: wallet.wallet + ":cash", text: t("현금화할 매도대금", "Sale proceeds kept in cash") + " · " + wallet.accountName + " · " + amount(wallet.bMinor)},
      wallet.aMinor > 0 && {key: wallet.wallet + ":unspent", text: t("주문 조건을 적용하고 남는 재투자금", "Reinvestment cash left under order limits") + " · " + wallet.accountName + " · " + amount(wallet.aMinor)},
    ].filter(note => !!note);
  });
}

export function formatOrderUnitPrice(quote: Quote, t: Translate): string {
  const price = quote.price.toLocaleString("en-US", {
    minimumFractionDigits: quote.currency === "USD" ? 2 : 0,
    maximumFractionDigits: 8,
  });
  const money = quote.currency === "USD" ? `$${price}` : t(`${price}원`, `₩${price}`);
  return quote.unit === "gram" ? t(`1g당 ${money}`, `${money}/g`) : t(`1주당 ${money}`, `${money}/share`);
}

export function formatBuyQuantity(order: SizedContributionOrder | undefined, quote: Quote, t: Translate): string {
  if (!order || order.quantity !== null || order.principalMinor === 0) {
    const quantity = order?.quantity ?? "0";
    if (quote.unit === "gram") return `${quantity}g`;
    return t(`${quantity}주`, quantity === "1" ? "1 share" : `${quantity} shares`);
  }

  // An amount order settles in native currency. Its share equivalent can
  // change at execution, even when the order's monetary amount is fixed.
  const shares = moneyFromMinor(order.principalMinor, order.currency) / quote.price;
  const estimate = shares.toLocaleString("en-US", { maximumSignificantDigits: 8 });
  return t(`금액 주문 · 약 ${estimate}주`, `Amount order · ≈${estimate} shares`);
}
