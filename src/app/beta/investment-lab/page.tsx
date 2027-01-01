import {requireBetaFixtureAccess,prepareBetaPageParams} from '@/lib/cairn-v2/server-access';
import {getBetaLabRead} from '@/lib/cairn-v2/server-lab';
import {BetaLab} from '@/components/cairn-v2/beta-lab';
import {streamScreen} from '../domain-screen';

export default async function Page({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}) {
  await requireBetaFixtureAccess();
  const params = await prepareBetaPageParams(await searchParams, '/beta/investment-lab');
  return streamScreen('/beta/investment-lab', params, async authorized => {
    const read = await getBetaLabRead(params, authorized);
    const {readReceipt, readEpoch, displayBinding} = read;
    return {
      screen: <BetaLab read={read}/>,
      previous: read.model && (read.state === "ready" || read.state === "partial")
        ? {readReceipt, readEpoch, displayBinding, content: <BetaLab read={{...read, displayBinding: undefined}}/>} : null,
    };
  });
}
