import { prepareBetaPageParams } from '@/lib/cairn-v2/server-access';
import { getBetaSimulationPage } from '@/lib/cairn-v2/server-simulation';
import { readPagePath } from '@/lib/cairn-v2/server-path-selection';
import { packSimulationChart } from '@/lib/cairn-v2/simulation-chart-transfer';
import { BetaSimulation } from '@/components/cairn-v2/beta-simulation';
import { CalculationGuideDialog } from '@/components/explanations/calculation-guide-dialog';
import { economicCalculationGuide } from '@/components/simulation/economic-calculation-guide';
import { EconomicDataEvidence } from '@/components/simulation/economic-execution-section';
import { SimulationPriceEvidence } from '@/components/simulation/simulation-price-evidence';
import { streamScreen } from '../domain-screen';

const currentHoldingsGuide = {
  ...economicCalculationGuide,
  intro: {
    ko: "계산에 포함된 종목의 현재 비중으로 시작해 중간 매매 없이 보유합니다. 환율과 미국 금리가 변하면 종목별 평가액과 비중도 달라집니다.",
    en: "Start with the current weights of included holdings and hold without trading. Values and weights can change as exchange rates and US yields move.",
  },
  steps: economicCalculationGuide.steps.filter(step => step.id === "evidence" || step.id === "state-and-paths"),
  notes: economicCalculationGuide.notes.slice(0, 2),
};

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await prepareBetaPageParams(await searchParams, '/beta/simulation');
  return streamScreen('/beta/simulation', params, async authorized => {
    const result = await getBetaSimulationPage(params, authorized);
    return simulationScreen(result);
  });
}

function simulationScreen({read, selection}: Awaited<ReturnType<typeof getBetaSimulationPage>>) {
  async function inspectPath(path: number, line: number[]) {
    'use server';
    if (!selection) return {error: 'detail_unavailable'};
    return readPagePath(selection, path, line);
  }
  const ready = selection?.model === 'economic' ? read.economic?.result.status === 'ready' : read.model?.execution.status === 'ready';
  const transfer = packSimulationChart(read);
  const screen = <BetaSimulation {...transfer} inspectPathAction={selection && ready ? inspectPath : undefined} economicEvidence={read.economic && <>
    <SimulationPriceEvidence frontier={read.economic.priceFrontier} latest={read.periods?.marketEnd === null} />
    <EconomicDataEvidence result={read.economic.result} />
    <CalculationGuideDialog guide={currentHoldingsGuide}
      label={{ ko: '계산 과정', en: 'How it works' }}
      title={{ ko: '경제지표에서 내 자산까지', en: 'From economic indicators to your assets' }} />
  </>} />;
  const {readReceipt, readEpoch, displayBinding, serviceDate} = read;
  // Never retain a server action or an in-flight comparison from another run.
  const previous = (ready || read.economic?.result.status === 'ready') && (read.state === 'ready' || read.state === 'partial') ? {
    readReceipt, readEpoch, displayBinding, serviceDate,
    content: <BetaSimulation {...transfer} read={{
      ...transfer.read,
      displayBinding: undefined, assetComparison: undefined,
      model: transfer.read.model && {...transfer.read.model, pathDetail: undefined},
      economic: transfer.read.economic && {...transfer.read.economic, pathDetail: undefined},
    }}/>,
  } : null;
  return {screen, previous};
}
