import {requireBetaFixtureAccess,prepareBetaPageParams} from '@/lib/cairn-v2/server-access';
import {getBetaAccountRead} from '@/lib/cairn-v2/server-accounts';
import {BetaAccounts} from '@/components/cairn-v2/beta-accounts';
import { readOnlyScreen } from '@/app/beta/read-only-screen';

export default async function Page({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}) {
  await requireBetaFixtureAccess();
  const path = '/beta/portfolio/accounts';
  const params = await prepareBetaPageParams(await searchParams, path);
  return readOnlyScreen(path, params, admit => getBetaAccountRead(params, admit),
    read => <BetaAccounts read={read}/>);
}
