"use client";
import Link from "next/link";
import { Button, PageTitle } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
export default function TradeImportError({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  const { t } = useI18n();
  return <main style={{ maxWidth: 640, margin: "80px auto", padding: 24 }}>
    <PageTitle>{t("거래 정보를 불러오지 못했어요.", "Could not load trades.")}</PageTitle>
    <p>{t("다시 불러온 뒤 검토 목록과 저장 여부를 확인해 주세요.", "Reload to check the review list and save status.")}</p>
    <Button onClick={retry}>{t("다시 불러오기", "Reload")}</Button>
    <p><Link href="/portfolio/ledger">{t("직접 거래 입력으로", "Enter manually")}</Link></p>
  </main>;
}
