import { getBetaDomainRead } from "@/lib/cairn-v2/server-read";
import { requireBetaFixtureAccess, prepareBetaPageParams } from "@/lib/cairn-v2/server-access";
import { normalizeBetaContext } from "@/lib/cairn-v2/navigation";
import { BetaWorkspace } from "@/components/cairn-v2/beta-workspace";
import { streamDomainScreen } from "../domain-screen";
export default async function BetaHistory({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireBetaFixtureAccess();
  const params = await prepareBetaPageParams(await searchParams, '/beta/history');
  return streamDomainScreen("/beta/history", params, <BetaWorkspace kind="history" initialContext={normalizeBetaContext(params)}/>,
    authorized => getBetaDomainRead(params, {includeCurrentValue:true,skipContribution:true}, authorized));
}
