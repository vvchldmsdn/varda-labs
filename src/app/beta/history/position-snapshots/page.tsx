import {requireBetaFixtureAccess,prepareBetaPageParams} from '@/lib/cairn-v2/server-access';
import {getBetaSnapshotRead} from '@/lib/cairn-v2/server-snapshots';
import {BetaSnapshots} from '@/components/cairn-v2/beta-snapshots';
import { readOnlyScreen } from '@/app/beta/read-only-screen';

export default async function Page({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}) {
  await requireBetaFixtureAccess();
  const path = '/beta/history/position-snapshots';
  const params = await prepareBetaPageParams(await searchParams, path);
  return readOnlyScreen(path, params, admit => getBetaSnapshotRead(params, 'positions', admit),
    read => <BetaSnapshots read={read}/>);
}
