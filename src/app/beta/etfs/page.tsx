import {requireBetaFixtureAccess,prepareBetaPageParams} from '@/lib/cairn-v2/server-access';
import {getBetaEtfRead} from '@/lib/cairn-v2/server-etfs';
import {BetaEtfs} from '@/components/cairn-v2/beta-etfs';
import { readOnlyScreen } from '@/app/beta/read-only-screen';

export default async function Page({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}) {
  await requireBetaFixtureAccess();
  const path = '/beta/etfs';
  const params = await prepareBetaPageParams(await searchParams, path);
  return readOnlyScreen(path, params, admit => getBetaEtfRead(params, admit),
    read => <BetaEtfs read={read}/>);
}
