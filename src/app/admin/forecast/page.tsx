import "server-only";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SecondaryPageHeader } from "@/components/secondary-page-header";
import { Form as CairnForm, Button as CairnButton } from "@/components/cairn-ui";
import { isActivityAdmin } from "@/lib/auth/member-activity-identity";
import { loadReport } from "@/lib/forecast/report";
import { forecastEnabled } from "@/lib/forecast/enabled";
import { localizedMetadata } from "@/lib/i18n/server";
import { ForecastReportView } from "./report-view";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  return localizedMetadata({ title: "예측 검증 | CAIRN LABS" }, "Forecast validation | CAIRN LABS");
}

async function readAdminReport() {
  if (!(await isActivityAdmin())) notFound();
  try {
    const { sqlClient } = await import("@/db/client");
    return await loadReport((statement, params) => sqlClient.query(statement, params));
  } catch {
    return null;
  }
}

export default async function AdminForecastPage() {
  const report = await readAdminReport();
  return (
    <main className="varda-secondary-page bg-[var(--paper)] text-[var(--ink)]">
      <SecondaryPageHeader />
      <div className="mx-auto w-full max-w-[1240px] pb-12">
        <Link href="/admin/market-sync" prefetch={false}
          className="inline-flex min-h-11 items-center text-sm font-medium text-[var(--muted)] hover:underline">
          ← 시장 데이터 동기화
        </Link>
        {report
          ? <ForecastReportView report={report} enabled={forecastEnabled()} />
          : <div role="alert" className="mt-4">
              <h1>예측 검증</h1>
              <p className="mt-3">저장된 검증 결과를 읽지 못했습니다. 데이터베이스 연결과 연구 테이블을 확인해 주세요.</p>
              <CairnForm method="get" action="/admin/forecast">
                <CairnButton type="submit" className="mt-4 inline-flex min-h-11 cursor-pointer items-center underline">
                  다시 조회
                </CairnButton>
              </CairnForm>
            </div>}
      </div>
    </main>
  );
}
