import { MobilePortfolioResearch } from "@/components/cairn-v2/mobile-portfolio-research";
import { normalizeBetaContext } from "@/lib/cairn-v2/navigation";
import { requireBetaFixtureAccess, prepareBetaPageParams } from "@/lib/cairn-v2/server-access";
import { getBetaDomainRead } from "@/lib/cairn-v2/server-read";

export default async function PortfolioResearchPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireBetaFixtureAccess();
  const params = await prepareBetaPageParams(await searchParams, "/beta/investment-lab/portfolio");
  const read = params.mode !== undefined ? await getBetaDomainRead(params, { allocationOnly: true, includeCurrentValue: true, historyWindow: "recent" }) : undefined;
  return <MobilePortfolioResearch initialContext={read?.context ?? normalizeBetaContext(params)} read={read} />;
}
