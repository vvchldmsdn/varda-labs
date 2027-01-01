import {redirect} from "next/navigation";
import {withHomeContributionDefault,readBetaHome} from "@/lib/cairn-v2/home-read";
import { getBetaDomainRead } from "@/lib/cairn-v2/server-read";
import { requireBetaFixtureAccess, prepareBetaPageParams } from "@/lib/cairn-v2/server-access";
import { normalizeBetaContext } from "@/lib/cairn-v2/navigation";
import { BetaHome } from "@/components/cairn-v2/beta-home";
import { streamDomainScreen } from "./domain-screen";

export default async function BetaPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireBetaFixtureAccess();
  const raw = await searchParams;
  if(raw.onboarding==="1") redirect("/beta/welcome");
  // A server redirect cannot see the fragment that opens the home details.
  const params = withHomeContributionDefault(await prepareBetaPageParams(raw, '/beta'));
  return streamDomainScreen("/beta", params, <BetaHome initialContext={normalizeBetaContext(params)}/>,
    async authorized => (await readBetaHome(params, {
      domain: (query, options) => getBetaDomainRead(query, {...options, skipContribution: params.previewOrders !== "1"}, authorized),
    })).read);
}
