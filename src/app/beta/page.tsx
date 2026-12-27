import {redirect} from "next/navigation";
import {defaultHomeContributionHref,readBetaHome} from "@/lib/cairn-v2/home-read";
import { getBetaDomainRead } from "@/lib/cairn-v2/server-read";
import { requireBetaFixtureAccess, prepareBetaPageParams } from "@/lib/cairn-v2/server-access";
import { normalizeBetaContext } from "@/lib/cairn-v2/navigation";
import { BetaHome } from "@/components/cairn-v2/beta-home";

export default async function BetaPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireBetaFixtureAccess();
  const raw = await searchParams;
  if(raw.onboarding==="1") redirect("/beta/welcome");
  const params = await prepareBetaPageParams(raw, '/beta');
  const defaultHref=defaultHomeContributionHref(params);
  if(defaultHref)redirect(defaultHref);
  const result=params.mode!==undefined?await readBetaHome(params,{domain:(query,options)=>getBetaDomainRead(query,{...options,skipContribution:params.previewOrders!=="1"})}):undefined;
  const read=result?.read;
  return <BetaHome initialContext={read?.context ?? normalizeBetaContext(params)} read={read} />;
}
