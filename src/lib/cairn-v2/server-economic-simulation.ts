import 'server-only';
import { createHash } from 'node:crypto';

import { getTrackedCurrencyEvidence } from '@/db/queries/currency-tracked-portfolio';
import { readResearchRevision } from '@/db/queries/investment-lab';
import { requiresNativePortfolioSurface } from '@/db/queries/native-portfolio-ledger';
import { economicResearchPresentation, getReadOnlyTenantSimulationOwnerEconomicResearch } from '@/db/queries/simulation-owner-economic';
import { admitNativeKrwEconomic } from '@/lib/native-economic-admission';
import { registerTenantSimulationPath } from '@/lib/server/simulation-path-details';
import { sharedExecutionOwnerEnabled } from '@/lib/simulation-execution-availability';
import { economicPathSnapshot } from '@/lib/simulation-path-snapshot';
import { adaptOwnerResearch } from './simulation-adapter';
import type { EconomicSimulationRead } from './simulation-contract';
import { simulationRecoveryReasons } from './simulation-recovery';
import type { SimulationRunOptions, SimulationPorts } from './simulation-service';
import { readSimulationMarketResearch, readSimulationPersonalHistory } from './simulation-shared-research';
import { packEconomicSelection } from './selected-economic-path';

// This port runs only after beta admission, including the owned scope, KRW and
// 90-return checks. The existing economic engine requires an admitted owner
// baseline. Keep its chart, private matrix and per-holding paths server-side.
export async function readBetaEconomicSimulation(
  options: SimulationRunOptions, preview: boolean,
  onSelection?: (packed: string, revisionHash: string) => void,
  onComparison?: (result: import('../simulation-owner-economic-research').ReadySimulationOwnerEconomicResearch, storedId?: string) => void,
): ReturnType<NonNullable<SimulationPorts['economic']>> {
  const { scope, tenantContext, serviceDate, periods } = options;
  const before = await readResearchRevision(options);
  const ownerResearchPromise = readSimulationMarketResearch(options, { economicBaseline: true });
  const [owner, personalHistory, native] = await Promise.all([
    ownerResearchPromise,
    readSimulationPersonalHistory(options),
    requiresNativePortfolioSurface(tenantContext, scope).then(required => required
      ? getTrackedCurrencyEvidence(tenantContext, scope, 'KRW', { asOf: options.now, collect: false, currentOnly: true })
      : null),
  ]);
  // An unready market matrix has no execution weights to reconcile.
  if (native && owner.execution.status === 'ready') {
    const admission = admitNativeKrwEconomic(native, owner);
    if (!admission.ready) return {
      state: 'unsupported', economicBlocker: admission.reason,
      message: '이 계좌의 평가액과 구성이 원화 경제모형의 계산 조건에 맞지 않습니다.',
    };
  }
  const result = await getReadOnlyTenantSimulationOwnerEconomicResearch({
    ownerResearchPromise, stateAsOfServiceDate: periods.marketEnd ?? serviceDate, includeDisplayPaths: true,
    retainReplay: !!onSelection,
  });
  if (before !== await readResearchRevision(options)) throw new Error('lab_revision_changed');

  const { coverage, instruments, source } = owner.execution;
  const { fountExcludedHoldingCount, fountExcludedValuationGapCount } = owner.inputPreflight.summary;
  const economic: EconomicSimulationRead = {
    result: economicResearchPresentation(result),
    coverage, instruments, source, priceFrontier: owner.priceFrontier, marketCoverage: owner.marketCoverage,
    excludedFount: fountExcludedHoldingCount + fountExcludedValuationGapCount,
    recoveryReasons: owner.execution.status === 'ready' ? [] : simulationRecoveryReasons(adaptOwnerResearch(owner)),
  };
  if (result.status !== 'ready') return {
    state: 'unavailable', message: '경제지표 경로의 계산 근거를 확인해 주세요.', personalHistory, economic,
  };
  if (!preview) {
    if (!sharedExecutionOwnerEnabled(process.env, tenantContext.ownerUserId)) economic.pathDetailNotice = 'disabled';
    else {
      try {
        const registration = await registerTenantSimulationPath(tenantContext, economicPathSnapshot(result, owner.execution));
        economic.pathDetail = registration.handle;
        economic.pathDetailNotice = registration.notice;
      } catch {
        economic.pathDetailNotice = 'storage';
      }
      if (before !== await readResearchRevision(options)) throw new Error('lab_revision_changed');
    }
  }
  if (onSelection && !economic.pathDetail) {
    try {
      const packed = packEconomicSelection(result, owner.execution);
      if (packed) onSelection(packed, createHash('sha256').update(String(before)).digest('hex'));
      else economic.pathDetailNotice = 'selection_unavailable';
    } catch {
      economic.pathDetailNotice = 'selection_unavailable';
    }
  }
  onComparison?.(result, economic.pathDetail?.executionId);
  const partial = economic.excludedFount > 0 || coverage.omittedWeightBps > 0 ||
    instruments.some(row => row.currentValueKrw > 0 && row.executionRole !== 'modeled');
  return {
    state: partial ? 'partial' : 'ready', personalHistory, economic,
    message: partial ? '포함 종목만 반영한 경제지표 경로입니다.' : '현재 구성에 환율과 금리 변화를 반영한 원화 경로입니다.',
  };
}
