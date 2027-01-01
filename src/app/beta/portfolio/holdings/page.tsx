import {requireBetaFixtureAccess,prepareBetaPageParams} from '@/lib/cairn-v2/server-access';
import {getBetaHoldingRead} from '@/lib/cairn-v2/server-holdings';
import {BetaHoldings} from '@/components/cairn-v2/beta-holdings';
import { readOnlyScreen } from '@/app/beta/read-only-screen';

export default async function Page({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}) {
  await requireBetaFixtureAccess();
  const path = '/beta/portfolio/holdings';
  const params = await prepareBetaPageParams(await searchParams, path);
  return readOnlyScreen(path, params, admit => getBetaHoldingRead(params, admit),
    read => <BetaHoldings read={read}/>);
}
