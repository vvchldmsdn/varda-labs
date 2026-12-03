"use client";
import { useMemo, useState } from "react";
import { MoneyInput } from "@/components/first-visit/money-input";
import { AdditionalContributionFlowScene, AdditionalContributionAllocationTable } from "@/components/additional-contribution/additional-contribution-result";
import { AdditionalContributionLogicDialog } from "@/components/additional-contribution/additional-contribution-logic-dialog";
import { buildDemoContribution } from "@/lib/demo-contribution";
import type { DemoHoldingRow } from "@/lib/demo-portfolio";
import { useI18n } from "@/components/i18n/locale-provider";
import styles from "./demo.module.css";
import { Field as CairnField, Select as CairnSelect, Status as CairnStatus } from "@/components/cairn-ui";


export function DemoContribution({ holdings }: { holdings: readonly DemoHoldingRow[] }) {
  const { t } = useI18n();
  const [amount, setAmount] = useState("1000000");
  const [equal, setEqual] = useState(false);
  const valid = /^\d+$/.test(amount) && Number(amount) <= 1_000_000_000;
  const preview = useMemo(() => valid ? buildDemoContribution(holdings, Number(amount), equal) : null, [holdings, amount, equal, valid]);
  return <div data-demo-ready="true"><p className={styles.explanation}>{t("금액과 목표를 바꾸면, 같은 배분 엔진이 결과를 다시 계산합니다.", "Change the amount or sample targets to compare allocations.")}</p>
    <div className={styles.controls}><CairnField>{t("추가 투자금 · 원", "Additional investment · KRW")}<MoneyInput value={amount} onValueChange={setAmount} aria-invalid={!valid} aria-describedby={!valid ? "demo-amount-error" : undefined}/></CairnField><CairnField>{t("샘플 목표 비중", "Sample target weights")}<CairnSelect value={equal ? "equal" : "sample"} onChange={event => setEqual(event.target.value === "equal")}><option value="sample">{t("샘플에 설정된 목표", "Sample targets")}</option><option value="equal">{t("종목마다 동일 비중", "Equal weights")}</option></CairnSelect></CairnField></div>
    {!valid ? <CairnStatus as="p" tone="danger" id="demo-amount-error" role="alert">{t("0원부터 10억 원까지, 정수 금액을 입력해 주세요.", "Enter a whole amount from ₩0 to ₩1,000,000,000.")}</CairnStatus> : null}
    <p className={styles.disclaimer}>{t("이번 매도 예정액을 매수 재원에 포함합니다. 이 샘플에는 120일선 자료가 없어 추세 감액은 0원입니다.", "Estimated sale proceeds help fund purchases. This sample has no MA120 history, so the trend reduction is zero.")}</p>
    {preview ? <><div className={styles.funding}><AdditionalContributionFlowScene preview={preview}/></div><AdditionalContributionLogicDialog preview={preview}/><AdditionalContributionAllocationTable preview={preview}/></> : valid ? <CairnStatus as="p" tone="neutral" role="status">{t("현재 입력으로 배분할 수 없습니다.", "These inputs cannot be allocated.")}</CairnStatus> : null}
  </div>;
}
