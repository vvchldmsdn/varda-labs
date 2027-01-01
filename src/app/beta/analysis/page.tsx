import {requireBetaFixtureAccess,prepareBetaPageParams} from '@/lib/cairn-v2/server-access';
import {getBetaAnalysisRead} from '@/lib/cairn-v2/server-analysis';
import {BetaAnalysis} from '@/components/cairn-v2/beta-analysis';
import { readOnlyScreen } from '@/app/beta/read-only-screen';

export default async function Page({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}) {
  await requireBetaFixtureAccess();
  const path = '/beta/analysis';
  const params = await prepareBetaPageParams(await searchParams, path);
  return readOnlyScreen(path, params, admit => getBetaAnalysisRead(params, admit),
    read => <BetaAnalysis read={read}/>);
}
