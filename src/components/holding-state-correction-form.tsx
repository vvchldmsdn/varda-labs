"use client";

import { SHARE_STEP } from "@/lib/share-quantity";
import { useActionFormReset } from "@/components/cairn-ui/client";

import { ManagementText, ManagementElement } from "@/components/i18n/management-text";
import { T } from "@/components/i18n/localized-text";
import { useActionState, useEffect, useState } from "react";
import { NativeLedgerNotice } from "@/components/native-ledger-notice";
import { NATIVE_LEDGER_REQUIRED_MESSAGE } from "@/lib/native-ledger-compatibility";

import { correctHoldingState } from "@/app/portfolio/holdings/actions";
import {
  HOLDING_STATE_CORRECTION_POLICY,
  type HoldingStateCorrectionActionState,
} from "@/lib/holding-state-correction";
import { Button as CairnButton, Checkbox, Field as CairnField, Form as CairnForm, InfoDisclosure, Input as CairnInput , Status as CairnStatus } from "@/components/cairn-ui";
import styles from "@/components/portfolio/management-forms.module.css";


const INITIAL_STATE: HoldingStateCorrectionActionState = Object.freeze({
  status: "idle",
  message: null,
});

export function HoldingStateCorrectionForm({
  holdingId,
  updatedAt,
  quantity,
  averageCost,
  currency,
  action: submitAction = correctHoldingState,
}: {
  holdingId: string;
  updatedAt: string;
  quantity: string;
  averageCost: string | null;
  currency: string;
  action?: typeof correctHoldingState;
}) {
  const [edits, setEdits] = useState<{
    quantity: string; averageCost: string; reason: string; confirmed: boolean; version: string;
  } | null>(null);
  const fields = edits ?? { quantity, averageCost: averageCost ?? "", reason: "", confirmed: false, version: updatedAt };
  const [state, action, pending] = useActionState(
    async (previous: HoldingStateCorrectionActionState, data: FormData) => {
      const result = await submitAction(previous, data);
      // Keep the submitted version and values, but require fresh consent on retry.
      setEdits(previousEdits => result.status === "success" || !previousEdits
        ? null : { ...previousEdits, confirmed: false });
      return result;
    },
    INITIAL_STATE,
  );
  const {formRef: actionFormRef, onReset: actionFormOnReset} = useActionFormReset(state);
  const messageId = `holding-correction-${holdingId}`;

  useEffect(() => {
    if (state.message && state.status !== "success") document.getElementById(messageId)?.focus();
  }, [state, messageId]);

  return (
    <details className={styles.disclosure}>
      <summary><ManagementText>{"수량·평균매입가 정정"}</ManagementText></summary>
      <CairnForm action={action} className={styles.form} onReset={actionFormOnReset} ref={actionFormRef}>
        {state.message === NATIVE_LEDGER_REQUIRED_MESSAGE ? <NativeLedgerNotice assetId={holdingId} action="cost_basis" /> : null}
        <input name="assetId" type="hidden" value={holdingId} />
        <input name="expectedUpdatedAt" type="hidden" value={fields.version} />

        <CairnField><ManagementText>{"현재 보유 수량"}</ManagementText><CairnInput
            aria-describedby={messageId}
            className={fieldClassName}
            value={fields.quantity}
            readOnly={pending}
            onChange={event => setEdits({ ...fields, quantity: event.currentTarget.value })}
            inputMode="decimal"
            min={SHARE_STEP}
            name="quantity"
            required
            step={SHARE_STEP}
            type="number"
          />
        </CairnField>
        <CairnField><ManagementText>{"1좌당 평균 매입가 ("}</ManagementText>{currency})
          <ManagementElement as="input"
            aria-describedby={messageId}
            className={fieldClassName}
            value={fields.averageCost}
            readOnly={pending}
            onChange={event => setEdits({ ...fields, averageCost: event.currentTarget.value })}
            inputMode="decimal"
            min="0.0001"
            name="averageCost"
            placeholder="평균 매입가 입력"
            step="0.0001"
            type="number"
          />
        </CairnField>
        <p className={styles.hint}><T ko="매입가 선택 · 비워 두면 기존 값 유지" en="Optional cost · leave blank to keep the saved value" /></p>
        <details className={styles.optional}><summary><T ko="메모 추가" en="Add a note" /></summary>
        <CairnField><ManagementText>{"정정 사유 (선택)"}</ManagementText><ManagementElement as="input"
            aria-describedby={messageId}
            className={fieldClassName}
            maxLength={HOLDING_STATE_CORRECTION_POLICY.reasonMaximumLength}
            name="reason"
            value={fields.reason}
            readOnly={pending}
            onChange={event => setEdits({ ...fields, reason: event.currentTarget.value })}
            placeholder="예: 최초 입력 수량 오기"
            type="text"
          />
        </CairnField>
        </details>

        <p className="text-xs leading-5 text-[var(--muted)]"><T ko="기존 매매와 과거 평가는 유지됩니다. 매매로 수량이 바뀌었다면 거래 기록에 입력해 주세요." en="Trades and past valuations stay unchanged. Use trade entry for buys and sells." /></p>
        <CairnField className="flex min-h-11 items-center gap-2 text-sm">
          <Checkbox required disabled={pending} checked={fields.confirmed} onChange={event => setEdits({ ...fields, confirmed: event.currentTarget.checked })} />
          <span><T ko={`기존 수량 ${quantity}을 확인했고, 입력한 값으로 현재 보유 정보를 정정합니다.`} en={`I reviewed the current quantity (${quantity}) and confirm this correction.`} /></span>
        </CairnField>
        <CairnButton variant="primary"
          size="lg"
          disabled={pending}
          type="submit"
        >
          <ManagementText>{pending ? "정정 중" : "현재 상태 정정"}</ManagementText>
        </CairnButton>
        <CairnStatus as="p" tone={state.status === "success" ? "success" : state.message ? "warning" : "neutral"}
          aria-live="polite"
          className={[
            "min-h-4 text-xs leading-5",
            state.status === "success" ? "text-[var(--brand)]" : "text-[var(--warning)]",
          ].join(" ")}
          tabIndex={-1}
          id={messageId}
        >
          <ManagementText>{state.message}</ManagementText>
        </CairnStatus>
        {state.status === "conflict" && <p className={styles.hint}>
          <T ko="입력한 내용은 이 화면에 남아 있어요. 새 탭에서 최신 보유 정보를 확인한 뒤 다시 입력해 주세요." en="Your edits remain here. Check the latest holding in a new tab before re-entering them." />
        </p>}
        <InfoDisclosure summary={<T ko="정정 기준" en="How corrections work" />}><p><T ko="매입가만 바꾸면 현재 평가액과 수량은 유지됩니다. 과거 거래와 저장된 평가 기록은 바뀌지 않습니다. 미등록 매입가는 나중에 입력할 수 있습니다." en="Changing only average cost keeps the current value and quantity unchanged. Past trades and saved valuations are not rewritten. You can add an unrecorded cost later." /></p>{currency === "USD" ? <p><T ko="USD 매입가 · 원화 손익은 현재 환율 기준, 매입 이후 환차손익 제외" en="Cost in USD · KRW profit/loss uses current FX and excludes FX gains or losses since purchase" /></p> : null}</InfoDisclosure>
      </CairnForm>
    </details>
  );
}

const fieldClassName =
  "w-full font-normal tabular-nums";
