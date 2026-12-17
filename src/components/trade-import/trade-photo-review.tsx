"use client";
import { Field, Fieldset, Input, Select, Status } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { Decimal, isCurrency } from "@/lib/money";
import { photoCandidates } from "@/lib/photo-instruments";
import {
  importIssue,
  importDay,
  overlappingFills,
  overlapsRecord,
  photoImportMessage,
  photoOrderingEntries,
  type ReviewedPhotoTrade,
  type TradeImportContext,
} from "@/lib/trade-photo-import";
import styles from "./trade-photo-import.module.css";
import { TradePhotoEvidence } from "./trade-photo-evidence";

export function TradePhotoReview({
  row,
  queue,
  context,
  disabled,
  change,
  error,
}: {
  error?: string;
  row: ReviewedPhotoTrade;
  queue: ReviewedPhotoTrade[];
  context: TradeImportContext;
  disabled: boolean;
  change: (patch: Partial<ReviewedPhotoTrade>) => void;
}) {
  const { t } = useI18n();
  const account = context.accounts.find((a) => a.id === row.accountId);
  const ownIndex = queue.findIndex((r) => r.key === row.key);
  const csv = row.source === "csv";
  const hints = csv ? [] : photoCandidates(row.label, account?.assets ?? []);
  const issue = error ?? importIssue(row, context, queue);
  let total = "—";
  try {
    total = Decimal.from(row.quantity.replaceAll(",", "")).mul(row.price.replaceAll(",", "")).toExactString();
  } catch {
    /* Unverified input. */
  }
  const dayEntries = photoOrderingEntries(row, context.entries).toSorted((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
  const day = importDay(row);
  const preceding = context.entries
    .filter((e) => e.accountId === row.accountId && e.date < day)
    .toSorted((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))
    .at(-1);
  const earlier = queue.slice(0, ownIndex).filter((r) => r.status === "review" && r.accountId === row.accountId && importDay(r) === day);
  return (
    <Fieldset className={styles.editor} disabled={disabled}>
      <legend>{t("체결 정보 확인", "Review the fill")}</legend>
      {!row.manual && !!row.label && (
        <p className={styles.hint}>
          {csv ? t("표에 적힌 종목", "From the table") : t("사진 속 종목", "From the photo")} · {row.label}
        </p>
      )}
      {!row.assetId && !!hints.length && (
        <p className={styles.hint}>
          {t("후보", "Candidates")} · {hints.map((h) => h.asset.ticker || h.asset.name).join(", ")}
        </p>
      )}
      <Field>
        {t("기록할 계좌", "Account")}
        <Select value={row.accountId} onChange={(e) => change({ accountId: e.target.value, assetId: "", afterEventId: "" })}>
          <option value="">{t("계좌 선택", "Choose an account")}</option>
          {context.accounts
            .filter((a) => a.active !== false)
            .map((a) => (
              <option value={a.id} key={a.id}>
                {a.name}
              </option>
            ))}
        </Select>
      </Field>
      <Field>
        {t("종목", "Holding")}
        <Select
          value={row.assetId}
          onChange={(e) => {
            const asset = account?.assets.find((a) => a.id === e.target.value);
            const currency = asset && isCurrency(asset.currency) ? asset.currency : row.currency;
            change({
              assetId: e.target.value,
              afterEventId: "",
              currency,
              ...(row.currency && currency !== row.currency
                ? { price: "", gross: "", priceSource: "missing", fractional: false, orderKrw: "", reportedFxRate: undefined, executionGrossKrw: undefined, netSettlementKrw: undefined }
                : {}),
            });
          }}
        >
          <option value="">{t("종목 선택", "Choose a holding")}</option>
          {account?.assets.map((a) => (
            <option value={a.id} key={a.id}>
              {a.name} · {a.ticker} · {a.currency} {a.archived ? t("· 보관됨", "· Archived") : ""}
            </option>
          ))}
        </Select>
      </Field>
      <div className={styles.pair}>
        <Field>
          {t("거래 종류", "Trade type")}
          <Select value={row.side} onChange={(e) => change({ side: e.target.value as "buy" | "sell", afterEventId: "" })}>
            <option value="buy">{t("매수", "Buy")}</option>
            <option value="sell">{t("매도", "Sell")}</option>
          </Select>
        </Field>
        <Field>
          {t("체결일 · 한국시간", "Fill date · Korea time")}
          <Input type="date" value={row.date} onChange={(e) => change({ date: e.target.value, afterEventId: "" })} />
        </Field>
      </div>
      {csv ? (
        <Field label={t("체결 시각 · 한국시간 (선택)", "Fill time · Korea time (optional)")}
          hint={t("시각을 모르면 비워 두세요. 오전 7시 이전 체결은 전날 거래와 함께 계산해요.", "Leave unknown times blank. Fills before 07:00 KST count toward the previous service day.")}>
          <Input type="text" autoComplete="off" placeholder="HH:MM:SS" value={row.time ?? ""} maxLength={8}
            onChange={(e) => change({ time: e.target.value, afterEventId: "" })} />
        </Field>
      ) : <p className={styles.hint}>
        {t(
          "주문일과 다르면 체결일로 바꿔 주세요. 시각은 미상으로 기록해요.",
          "Use the fill date if it differs from the order date. Execution time is recorded as unknown.",
        )}
      </p>}
      <Field>
        {t("거래 방식", "Trading method")}
        <Select
          value={row.fractional ? "fractional" : "regular"}
          onChange={(e) => change({ fractional: e.target.value === "fractional", orderKrw: "" })}
        >
          <option value="regular">{t("일반", "Regular")}</option>
          <option value="fractional">{t("소수점", "Fractional")}</option>
        </Select>
      </Field>
      {row.fractional && (
        <Field>
          {t("원화 주문금액", "Order budget in KRW")}
          <Input inputMode="numeric" value={row.orderKrw ?? ""} maxLength={24} onChange={(e) => change({ orderKrw: e.target.value })} />
        </Field>
      )}
      <div className={styles.pair}>
        <Field>
          {t("체결 수량", "Executed quantity")}
          <Input
            inputMode="decimal"
            maxLength={24}
            value={row.quantity}
            onChange={(e) =>
              change({ quantity: e.target.value, ...(row.priceSource === "derived" ? { price: "", priceSource: "missing" } : {}) })
            }
          />
        </Field>
        <Field>
          {row.fractional ? t("달러 체결단가", "Execution price in USD") : t("체결 단가", "Execution price")}
          <Input
            inputMode="decimal"
            maxLength={30}
            value={row.price}
            onChange={(e) => change({ price: e.target.value, priceSource: "reported" })}
          />
        </Field>
      </div>
      <Field>
        {t("단가 통화", "Price currency")}
        <Select
          value={row.currency}
          onChange={(e) =>
            change({
              currency: e.target.value as ReviewedPhotoTrade["currency"],
              ...(row.currency ? { price: "", gross: "", priceSource: "missing", reportedFxRate: undefined, executionGrossKrw: undefined, netSettlementKrw: undefined } : {}),
            })
          }
        >
          <option value="">{t("확인 필요", "Confirm currency")}</option>
          <option value="USD">USD · {t("달러", "US dollar")}</option>
          <option value="KRW">KRW · {t("원", "Korean won")}</option>
        </Select>
      </Field>
      {row.priceSource === "derived" && (
        <Status as="p">
          {t(
            "체결금액 ÷ 수량으로 계산한 단가예요. 주문 가격과 다를 수 있어요.",
            "Price is derived from filled amount ÷ quantity. It may differ from the order price.",
          )}
        </Status>
      )}
      <TradePhotoEvidence row={row} change={change} t={t} />
        <div className={styles.csvCosts}>
          <Field label={t("비용 통화", "Charge currency")}>
            <Select value={row.chargeCurrency ?? ""} onChange={(e) => change({ chargeCurrency: e.target.value as ReviewedPhotoTrade["chargeCurrency"] })}>
              <option value="">{t("미확인", "Unknown")}</option>
              <option value="KRW">KRW</option>
              <option value="USD">USD</option>
            </Select>
          </Field>
          <div className={styles.pair}>
            <Field label={t("수수료", "Fee")}>
              <Input inputMode="decimal" maxLength={24} placeholder={t("미확인", "Unknown")} value={row.fee ?? ""} onChange={(e) => change({ fee: e.target.value })}/>
            </Field>
            <Field label={t("세금", "Tax")}>
              <Input inputMode="decimal" maxLength={24} placeholder={t("미확인", "Unknown")} value={row.tax ?? ""} onChange={(e) => change({ tax: e.target.value })}/>
            </Field>
          </div>
          <p className={styles.hint}>{t("미확인은 빈칸으로 두고, 비용이 없다고 확인한 경우에만 0을 입력하세요.", "Leave unknowns blank. Enter 0 only for a confirmed zero charge.")}</p>
        </div>
      <div className={styles.total}>
        <span>{t("기록할 체결금액", "Consideration to record")}</span>
        <strong>
          {row.gross || total} <small>{row.currency}</small>
        </strong>
        <span>{row.gross ? t("사진 속 체결 총액 · 수수료·세금 제외", "Photo total before fees and taxes") : t("수량 × 단가 · 수수료·세금 제외", "Quantity × price · before fees and taxes")}</span>
      </div>
      {!row.source && !row.manual && <Field label={t("사진 속 체결 총액 · 선택", "Execution total in photo · optional")}>
        <Input inputMode="decimal" maxLength={30} value={row.gross} onChange={e => change({ gross: e.target.value })} />
        <span className={styles.hint}>{t("수량 × 단가", "Quantity × price")} · {total} {row.currency}</span>
      </Field>}
      <p className={styles.hint}>
        {t("주문금액과 순정산액은 참고용이에요. 원화 체결대금이나 환율은 확인된 값만 입력하세요.", "Enter only confirmed gross or FX. Order amounts and net cash are for reference.")}
      </p>
      {(row.afterEventId ||
        dayEntries.some((e) => overlapsRecord(row, e) && e.assetId === row.assetId && [row.side === "buy" ? "sell" : "buy", "split", "cost_basis"].includes(e.type)) ||
        earlier.some((e) => overlappingFills(row, e) && e.assetId === row.assetId && e.side !== row.side)) && (
        <Field>
          {t("같은 날, 이 거래 직전의 기록", "Immediately preceding trade")}
          <Select
            value={row.afterEventId === preceding?.id ? "first" : row.afterEventId}
            onChange={(e) => change({ afterEventId: e.target.value })}
          >
            <option value="">{t("거래 순서 확인", "Check transaction order")}</option>
            {preceding && <option value="first">{t("이 날짜의 첫 거래", "First trade on this date")}</option>}
            {dayEntries.map((e, i) => (
              <option value={e.id} key={e.id}>
                {i + 1}. {e.type === "buy" ? t("매수", "Buy") : e.type === "sell" ? t("매도", "Sell") : t("기존 기록", "Existing record")} ·{" "}
                {account?.assets.find((a) => a.id === e.assetId)?.ticker ?? ""} {e.quantity ?? ""} · {e.dateOnly ? e.date : new Date(Date.parse(e.at) + 9 * 3600000).toISOString().slice(0, 19).replace("T", " ")}
              </option>
            ))}
            {earlier.map((r) => (
              <option key={r.key} value={`queue:${r.key}`}>
                {t("이번 목록", "This batch")} · {account?.assets.find((a) => a.id === r.assetId)?.ticker || r.label}{" "}
                {r.side === "buy" ? t("매수", "Buy") : t("매도", "Sell")} {r.quantity}
                {t("주 다음", " shares")} {r.date} {r.time}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field className={styles.confirm}>
        <Input type="checkbox" checked={row.verified} onChange={(e) => change({ verified: e.target.checked })} />
        {csv
          ? t("표와 종목·체결 내역·비용을 대조했으며 시작 잔고에 포함되지 않은 거래임을 확인했어요.",
              "I checked the holding, fill and charges against the table. This trade is outside my opening holdings.")
          : row.manual
          ? t(
              "직접 입력한 체결 내역과 시작 잔고에 포함되지 않은 거래임을 확인했어요.",
              "I verified this manual entry is not in the opening balance.",
            )
          : t(
              "사진과 종목·체결일·수량·단가를 대조했어요. 처음 확인한 보유 수량에 포함되지 않은 거래예요.",
              "I verified the holding, fill date, quantity and price. This trade is not included in the opening holdings.",
            )}
      </Field>
      {issue && (error || issue !== "review_required") && (
        <div tabIndex={-1} id={"trade-error-" + row.key}>
          <Status as="p" tone="warning">
            {photoImportMessage(issue, t)}
          </Status>
        </div>
      )}
    </Fieldset>
  );
}
