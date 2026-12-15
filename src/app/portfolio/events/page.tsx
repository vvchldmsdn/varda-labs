import { localizedMetadata } from "@/lib/i18n/server";
import { ManagementText, ManagementElement } from "@/components/i18n/management-text";
import { SecondaryPageHeader } from "@/components/secondary-page-header";
import Link from "next/link";

import { AccountScopeTabs } from "@/components/account-scope-tabs";
import { TenantEventSummary } from "@/components/events/tenant-event-summary";
import { TenantEventTable } from "@/components/events/tenant-event-table";
import {
  getReadOnlyTenantEvents,
  type TenantEventLedgerQueryResult,
} from "@/db/queries/tenant-events";
import { resolveCurrentTenantContext } from "@/lib/auth/current-tenant-context";
import { normalizePortfolioAccountScope } from "@/lib/portfolio-account-scope";
import { sessionResolutionEvidence } from "@/lib/session-resolution-evidence";
import type { SessionResolverResult } from "@/lib/session-resolver-contract";
import { InfoDisclosure, PageTitle as CairnPageTitle } from "@/components/cairn-ui";
import { T } from "@/components/i18n/localized-text";
import { getReadOnlyTenantPortfolioAnalysisScopeContext } from "@/db/queries/portfolio-analysis-scopes";
import { nativeLedgerRecordsHref } from "@/lib/native-ledger-records";


export const dynamic = "force-dynamic";

export async function generateMetadata() {
  return localizedMetadata({ title: "거래·자산 이벤트 | CAIRN LABS" }, "Transactions and asset events | CAIRN LABS");
}

type TenantEventsPageProps = {
  searchParams: Promise<{
    account?: string | string[];
  }>;
};

export default async function TenantEventsPage({
  searchParams,
}: TenantEventsPageProps) {
  const [params, resolution] = await Promise.all([
    searchParams,
    resolveCurrentTenantContext(),
  ]);
  const scope = normalizePortfolioAccountScope(params.account);
  const [result, catalog] = resolution.ok
    ? await Promise.all([getReadOnlyTenantEvents({
        tenantContext: resolution.tenantContext,
        scope,
      }), getReadOnlyTenantPortfolioAnalysisScopeContext({ account: scope, tenantContext: resolution.tenantContext })])
    : [null, null];
  const selected = catalog?.state === "ready" && catalog.resolution.state === "resolved" ? catalog.resolution.scope : null;
  const recordsHref = nativeLedgerRecordsHref(selected?.kind === "account" ? selected.accountId : undefined);
  const evidence = isEvidenceResult(result) ? result : null;

  return (
    <main className="varda-secondary-page min-h-screen bg-[var(--paper)] px-4 py-10 text-[var(--ink)]">
      <SecondaryPageHeader />
      <section className="mx-auto w-full max-w-6xl rounded-lg border border-[var(--line)] bg-[var(--surface)] p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold text-[var(--muted)]">Cairn Labs</p>
            <CairnPageTitle className="mt-2 text-2xl font-semibold tracking-normal"><T ko="내 계좌에 연결된 거래와 자산 변경 기록" en="Trades and asset changes linked to your accounts" /></CairnPageTitle>
            <p className="mt-2 text-sm text-[var(--muted)]"><T ko="날짜별 변경 내역입니다. 직접 입력한 거래는 거래 기록에서 확인하고 수정할 수 있어요." en="Changes are listed by date. You can review and edit manually entered trades in your transaction journal." /></p>
          </div>
          <ManagementElement as="nav" className="flex flex-wrap gap-2" aria-label="관련 근거 화면">
            {selected && <PageLink href={recordsHref}><T ko="직접 기록한 거래 보기" en="View recorded transactions" /></PageLink>}
            <PageLink href="/portfolio/accounts?account=all"><ManagementText>{"계정"}</ManagementText></PageLink>
            <PageLink href="/portfolio/holdings?account=all"><ManagementText>{"보유 종목"}</ManagementText></PageLink>
            <PageLink href="/portfolio/position-snapshots?account=all"><ManagementText>{"포지션 스냅샷"}</ManagementText></PageLink>
            <PageLink href="/auth/session"><ManagementText>{"세션 근거"}</ManagementText></PageLink>
          </ManagementElement>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--line)] pt-6">
          <p className="text-sm font-semibold">
            {eventReadEvidence(result, resolution)}
          </p>
          <AccountScopeTabs
            basePath="/portfolio/events"
            selectedAccount={scope}
          />
        </div>

        {evidence ? (
          <>
            {evidence.state === "partial" ? (
              <p className="mt-3 rounded-md border border-[var(--warning-soft)] bg-[var(--surface)] p-3 text-sm text-[var(--warning)]"><T ko="확인할 수 없는 기록이 있거나 표시 한도를 넘어 일부만 보여드려요. 전체 거래 내역과 다를 수 있어요." en="Some records could not be verified or exceed the display limit. Only part of the history is shown." /></p>
            ) : null}
            <TenantEventSummary result={evidence} />
            <TenantEventTable events={evidence.events} />
          </>
        ) : result?.state === "no_data" ? (
          <p className="mt-5 text-sm text-[var(--muted)]"><T ko="선택한 범위에 연결된 거래나 자산 변경이 없어요." en="No trades or asset changes are linked to the selected scope." /></p>
        ) : (
          <p className="mt-5 text-sm text-[var(--warning)]"><T ko="로그인 상태와 내 계좌 연결, 기록의 정확성을 확인한 뒤에만 내역을 볼 수 있어요." en="Records are shown only after sign-in, account ownership and record integrity are verified." /></p>
        )}
        {(evidence || result?.state === "no_data") && <InfoDisclosure summary={<T ko="표시되지 않는 기록" en="Records left out" />}>
          <T ko="계좌 이름만 같고 내 계좌에 연결된 사실을 확인할 수 없는 이전 기록은 제외해요." en="Earlier records without a verified account link are excluded, even when the account name matches." />
        </InfoDisclosure>}
      </section>
    </main>
  );
}

function PageLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className="rounded-md border border-[var(--line)] bg-white px-4 py-2 text-sm font-semibold text-[var(--ink)] hover:bg-[var(--wash)]"
    >
      <ManagementText>{children}</ManagementText>
    </Link>
  );
}

function eventReadEvidence(
  result: TenantEventLedgerQueryResult | null,
  resolution: SessionResolverResult,
) {
  if (result === null) {
    return <><ManagementText>{sessionResolutionEvidence(resolution)}</ManagementText> · <T ko="기록을 조회하지 않았어요." en="No records were retrieved." /></>;
  }
  if (result.state === "unavailable") return <T ko="지금은 기록을 불러올 수 없어요." en="Records are temporarily unavailable." />;
  if (result.state === "integrity_error") return <T ko="기록을 확인할 수 없어 표시를 중단했어요." en="These records could not be verified." />;
  if (result.state === "no_data") return <T ko="기록 0건" en="0 records" />;
  return result.state === "partial"
    ? <T ko={`일부 기록 · ${result.eventCount}건`} en={`Partial history · ${result.eventCount} records`} />
    : <T ko={`확인된 기록 ${result.eventCount}건`} en={`${result.eventCount} verified records`} />;
}

function isEvidenceResult(
  result: TenantEventLedgerQueryResult | null,
): result is Extract<TenantEventLedgerQueryResult, { state: "ready" | "partial" }> {
  return result?.state === "ready" || result?.state === "partial";
}
