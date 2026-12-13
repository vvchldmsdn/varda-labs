import { prepareBetaPageParams } from '@/lib/cairn-v2/server-access';
import { getBetaSimulationPage } from '@/lib/cairn-v2/server-simulation';
import { readPagePath } from '@/lib/cairn-v2/server-path-selection';
import { packSimulationChart } from '@/lib/cairn-v2/simulation-chart-transfer';
import { BetaSimulation } from '@/components/cairn-v2/beta-simulation';
import { CalculationGuideDialog } from '@/components/explanations/calculation-guide-dialog';
import { economicCalculationGuide } from '@/components/simulation/economic-calculation-guide';
import { EconomicDataEvidence } from '@/components/simulation/economic-execution-section';
import { SimulationPriceEvidence } from '@/components/simulation/simulation-price-evidence';

const currentHoldingsGuide = {
  ...economicCalculationGuide,
  intro: {
    ko: "현재 보유 비중을 유지하고, 환율과 미국 금리가 변할 때의 가상 경로를 계산합니다.",
    en: "Simulate your current allocation as exchange rates and US yields change.",
  },
  steps: economicCalculationGuide.steps.filter(step => step.id === "evidence" || step.id === "state-and-paths"),
  notes: economicCalculationGuide.notes.slice(0, 2),
};

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await prepareBetaPageParams(await searchParams, '/beta/simulation');
  const { read, selection } = await getBetaSimulationPage(params);
  async function inspectPath(path: number, line: number[]) {
    'use server';
    if (!selection) return {error: 'detail_unavailable'};
    return readPagePath(selection, path, line);
  }
  return <BetaSimulation {...packSimulationChart(read)} inspectPathAction={selection && read.model?.execution.status === 'ready' ? inspectPath : undefined} economicEvidence={read.economic && <>
    <SimulationPriceEvidence frontier={read.economic.priceFrontier} latest={read.periods?.marketEnd === null} />
    <EconomicDataEvidence result={read.economic.result} />
    <CalculationGuideDialog guide={currentHoldingsGuide}
      label={{ ko: '계산 과정', en: 'How it works' }}
      title={{ ko: '경제지표에서 내 자산까지', en: 'From economic indicators to your assets' }} />
  </>} />;
}
