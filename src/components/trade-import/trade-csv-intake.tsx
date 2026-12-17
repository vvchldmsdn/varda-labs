import { useRef, useState } from "react";
import { Button, Field, FormActions, Input, Select, Status, Textarea } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import {
  parseTradeCsv, TRADE_BATCH_LIMIT, TRADE_FILE_LIMIT, tradeCsvExample, tradeCsvHeader, tradeCsvHeaderEn,
  type TradeCsvError, type TradeCsvRow,
} from "@/lib/trade-csv";
import type { TradeImportContext } from "@/lib/trade-photo-import";
import styles from "./trade-photo-import.module.css";

function issueText(error: TradeCsvError, t: (ko: string, en: string) => string) {
  const { line, column, issue } = error;
  const label = line ? t(`${line}행`, `Row ${line}`) + (column ? t(` ${column}열`, ` column ${column}`) : "") + " · " : "";
  return label + ({
    large: t("256 KB 이하로 나눠 주세요.", "Use batches up to 256 KB."),
    empty: t("열 제목과 체결 내역을 함께 넣어 주세요.", "Include column headings and at least one fill."),
    limit: t("검토 목록은 최대 50건입니다. 목록에 남은 건수만큼 나눠 주세요.", "The review holds 50 rows. Split the input to fit."),
    quote: t("큰따옴표를 닫고 한 줄에 한 건씩 넣어 주세요.", "Check the quotes. Use one line per fill."),
    columns: t('열 개수를 맞춰 주세요. 쉼표가 있는 숫자는 "1,000"처럼 감싸 주세요.', 'Check the column count. Quote numbers like "1,000".'),
    unknown: t("지원하지 않는 열입니다. 양식에 있는 열만 복사해 주세요.", "Unsupported column. Copy only the columns in the template."),
    duplicate: t("같은 의미의 열이 두 개 있어요. 한 열만 남겨 주세요.", "Duplicate column. Keep only one."),
    header: t("체결일·종목·매매구분·체결수량·체결단가·통화가 필요해요.", "Include date, ticker, side, quantity, price and currency."),
    date: t("체결일을 연-월-일로 입력해 주세요.", "Use YYYY-MM-DD for the fill date."),
    time: t("한국 시각을 초까지 한 번만 입력하거나 비워 주세요.", "Use one KST time with seconds, or leave it blank."),
    instrument: t("종목코드 또는 종목명을 확인해 주세요.", "Check the ticker or name."),
    side: t("매수 또는 매도만 입력해 주세요.", "Enter buy or sell."),
    status: t("체결 완료된 거래만 넣어 주세요.", "Include only filled orders."),
    quantity: t("수량은 0보다 커야 해요. 소수점 8자리까지 지원합니다.", "Enter a positive quantity with up to eight decimals."),
    price: t("단가는 0보다 커야 해요. 소수점 12자리까지 지원합니다.", "Enter a positive fill price with up to twelve decimals."),
    currency: t("체결 통화는 KRW 또는 USD로 입력해 주세요.", "Use KRW or USD for the price currency."),
    order: t("달러 체결의 원화 주문금액은 양의 정수로 입력해 주세요. 모르면 비워 두세요.", "Use a positive whole KRW budget for USD fills, or leave it blank."),
    charges: t("수수료·세금과 비용 통화를 함께 확인해 주세요. 원화는 정수, 달러는 소수점 두 자리까지 지원합니다.", "Check the fee, tax and charge currency. Use whole KRW or up to two decimals for USD."),
  })[issue];
}

export function TradeCsvIntake({
  accounts, accountId, onAccountChange, remaining, disabled, onAdd, onPending,
}: {
  accounts: TradeImportContext["accounts"];
  accountId: string;
  onAccountChange: (id:string) => void;
  remaining: number;
  disabled: boolean;
  onAdd: (rows: TradeCsvRow[], accountId: string) => void;
  onPending: (pending: boolean) => void;
}) {
  const { t } = useI18n();
  const file = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [reading, setReading] = useState(false);
  const [errors, setErrors] = useState<TradeCsvError[]>([]);
  const [message, setMessage] = useState("");
  const header = t(tradeCsvHeader, tradeCsvHeaderEn);
  const locked = reading || disabled;

  function edit(value: string) {
    setErrors([]);
    setMessage("");
    setText(value);
    onPending(!!value.trim());
  }

  async function readFile(source: File) {
    if (locked || text.trim()) return;
    setErrors([]);
    setMessage("");
    if (source.size > TRADE_FILE_LIMIT) {
      setErrors([{ issue: "large", line: 0 }]);
      return;
    }
    setReading(true);
    onPending(true);
    try {
      const bytes = await source.arrayBuffer();
      let decoded: string;
      try {
        decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        decoded = new TextDecoder("euc-kr", { fatal: true }).decode(bytes);
      }
      if (decoded.includes("\0")) throw new Error("binary");
      edit(decoded);
      if (!decoded.trim()) setErrors([{ issue: "empty", line: 0 }]);
    } catch {
      onPending(false);
      setMessage(t("UTF-8 또는 한국어(CP949) CSV로 저장하거나 표를 직접 붙여넣어 주세요.", "Use a UTF-8 or CP949 CSV file, or paste the table."));
    } finally {
      setReading(false);
    }
  }

  function add() {
    if (locked) return;
    if (!accounts.some((a) => a.id === accountId && a.active !== false)) {
      setMessage(t("이번 내역을 기록할 계좌를 선택해 주세요.", "Select the account for these fills."));
      return;
    }
    const result = parseTradeCsv(text, remaining);
    if (result.errors.length) {
      setErrors(result.errors);
      return;
    }
    onAdd(result.rows, accountId);
    edit("");
  }

  return (
    <div className={styles.csv}>
      <p className={styles.hint}>
        {t("한 계좌의 매수·매도 내역만 넣어 주세요. 원본은 이 기기에서만 읽어요.", "Use fills from one account. The original stays on this device.")}
        {" "}{t(`최대 ${TRADE_BATCH_LIMIT}건 · 256 KB`, `Up to ${TRADE_BATCH_LIMIT} rows · 256 KB`)}
      </p>
      <Field label={t("가져올 계좌", "Import into account")}>
        <Select value={accountId} disabled={locked} onChange={(e) => { onAccountChange(e.target.value); setMessage(""); }}>
          <option value="">{t("계좌 선택", "Choose an account")}</option>
          {accounts.filter((a) => a.active !== false).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </Select>
      </Field>
      <FormActions>
        <Input hidden type="file" ref={file} accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values" disabled={locked || !!text.trim()}
          aria-label={t("거래 CSV 파일", "Trade CSV file")}
          onChange={(event) => {
            const source = event.target.files?.[0];
            event.target.value = "";
            if (source) void readFile(source);
          }} />
        <Button type="button" disabled={locked || !!text.trim()} onClick={() => file.current?.click()}>
          {reading ? t("읽는 중…", "Reading…") : t("CSV 파일 선택", "Choose CSV")}
        </Button>
        <a href={"data:text/csv;charset=utf-8," + encodeURIComponent("\uFEFF" + header + "\r\n")} download="cairn-trades.csv">
          {t("빈 양식 받기", "Download template")}
        </a>
      </FormActions>
      <Field label={t("엑셀 표 또는 CSV 붙여넣기", "Paste a spreadsheet or CSV")}>
        <Textarea rows={4} value={text} disabled={locked} placeholder={header} onChange={(e) => edit(e.target.value)}
          spellCheck={false} autoComplete="off" autoCorrect="off" autoCapitalize="none" aria-invalid={!!errors.length}/>
      </Field>
      <details className={styles.help}>
        <summary>{t("입력 예시와 선택 항목", "Example and optional columns")}</summary>
        <p>{t("체결일·종목코드(또는 종목명)·매매구분·체결수량·체결단가·통화는 필수예요. 제목을 포함해 쉼표나 탭으로 구분해 주세요.", "Include date, ticker or name, side, quantity, price and currency. Use comma or tab separators and include headings.")}</p>
        <pre>{header + "\n" + t(tradeCsvExample, tradeCsvExample.replace("매수", "buy"))}</pre>
        <p>{t("체결일과 시각은 한국 시간 기준이에요. 시각이 없으면 날짜만 기록해요. 수량은 소수점 8자리까지 지원해요.", "Use Korea time. A blank time stores only the date. Quantities support up to eight decimals.")}</p>
        <p>{t("달러 소수점 거래의 원화 주문금액은 실제 결제액과 구분해요. 수수료·세금은 비용 통화와 함께 입력하고, 미확인은 빈칸, 확인한 0은 숫자 0으로 적어 주세요.", "KRW order budgets for fractional USD trades are separate from settlement. Specify the charge currency for fees or tax. Leave unknowns blank and enter 0 only when confirmed.")}</p>
        <p>{t("계좌번호나 결제·정산액 등 양식 밖의 열은 빼 주세요. 검토 항목만 이 브라우저에 임시 보관하며, 저장할 때 확인한 체결 정보만 전송해요.", "Remove account numbers, settlement amounts and other unsupported columns. Only review fields are kept as a browser draft. Only confirmed fills are sent when saving.")}</p>
      </details>
      {!!errors.length && (
        <Status role="alert" tone="danger">
          {t("추가하지 않았어요. 아래 항목을 고쳐 주세요.", "Nothing added. Correct the following.")}
          <ul>{errors.map((error) => <li key={error.line}>{issueText(error, t)}</li>)}</ul>
        </Status>
      )}
      {message && <Status role="alert" tone="warning">{message}</Status>}
      <FormActions>
        <Button type="button" variant="primary" disabled={locked || !text.trim()} onClick={add}>
          {t("검토 목록에 추가", "Add to review")}
        </Button>
        {!!text && <Button type="button" variant="ghost" disabled={locked} onClick={() => edit("")}>{t("입력 지우기", "Clear input")}</Button>}
      </FormActions>
    </div>
  );
}
