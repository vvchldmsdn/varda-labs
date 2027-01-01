import { getBetaDomainRead } from "@/lib/cairn-v2/server-read";
import { requireBetaFixtureAccess, prepareBetaPageParams } from "@/lib/cairn-v2/server-access";
import { normalizeBetaContext } from "@/lib/cairn-v2/navigation";
import { BetaWorkspace } from "@/components/cairn-v2/beta-workspace";
import { streamDomainScreen } from "../../domain-screen";
export default async function BetaStructure({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireBetaFixtureAccess();
  const params = await prepareBetaPageParams(await searchParams, '/beta/portfolio/structure');
  return streamDomainScreen("/beta/portfolio/structure", params, <BetaWorkspace kind="structure" initialContext={normalizeBetaContext(params)}/>,
    authorized => getBetaDomainRead(params, {includeCurrentValue:true,structureOnly:true}, authorized));
}
