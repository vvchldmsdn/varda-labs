import { projectReviewedHeatmap, unavailableHeatmap, type BetaHeatmapRead } from "./heatmap-contract";
import type { ContributionPnlSign } from "../additional-contribution-policy-engine.ts";
import { parseSaleExclusionKeys } from "../additional-contribution-sale-exclusions.ts";
import { buildContributionOrderOptions } from "./contribution-order-plan.ts";
import type { BetaContext, BetaCurrency } from "./navigation";
import { alignCurrentValueWithReview, type OriginalCurrentValuePresentation } from "./current-value-presentation";
import { projectReviewedCurrentMovement } from "./reviewed-current-movement.ts";
import {
  adaptBetaRead,
  blankDomainView,
  type DomainRead,
  type BetaHistoryRead,
} from "./read-contract.ts";
import type { SessionResolverResult } from "../session-resolver-contract";
import type { TenantPortfolioAnalysisScopeContextResult } from "../../db/queries/portfolio-analysis-scopes";
import type { DashboardData } from "../portfolio-dashboard";
import type { PortfolioStructureResult } from "../portfolio-structure";
import type { PortfolioAnalysisScope } from "../portfolio-analysis-scope";
import type { TenantContext } from "../session-resolver-contract";
import type { TenantApprovedTargetPolicyReadResult } from "../../db/queries/target-policy";
import { resolveSnapshotCycle } from "../snapshots/market-calendar.ts";
import {
  adaptTargets,
  adaptContribution,
  initialContribution,
  parseContributionInput,
  parseMinimumBuyPct,
  unavailableTargets,
  type TargetModel,
  type ContributionPreview,
} from "./planning-contract.ts";
type Params = Record<string, string | string[] | undefined>;
type ReadArgs = {
  serviceDate: string;
  scope: PortfolioAnalysisScope;
  analysisScopes: readonly PortfolioAnalysisScope[];
  tenantContext: TenantContext;
};
export type BetaReadPorts = {
  session: () => Promise<SessionResolverResult>;
  scopes: (args: {
    scope?: string | string[];
    account?: string | string[];
    tenantContext: TenantContext;
  }) => Promise<TenantPortfolioAnalysisScopeContextResult>;
  dashboard: (args: ReadArgs & { asOf: Date }) => Promise<DashboardData>;
  currentValue?: (args: ReadArgs & {currency:BetaCurrency;dashboard:DashboardData}) => Promise<OriginalCurrentValuePresentation>;
  structure: (args: ReadArgs & { asOf: Date }) => Promise<PortfolioStructureResult>;
  heatmap?: (args: ReadArgs & { dashboard: DashboardData }) => Promise<BetaHeatmapRead>;
  history?: (args: ReadArgs & {currency:BetaCurrency}) => Promise<BetaHistoryRead>;
  targets?: (args: ReadArgs & { asOf?: Date }) => Promise<TargetModel>;
  contribution?: (
    args: ReadArgs & { cashAmountKrw: number; now: Date; pnlSigns?: Record<string, ContributionPnlSign>; excludedSellKeys?: readonly string[]; minimumBuyPct?: number },
  ) => Promise<ContributionPreview>;
  legacyPolicy?: (args: ReadArgs) => Promise<TenantApprovedTargetPolicyReadResult>;
  now?: () => Date;
};
export function domainContext(params: Params): BetaContext {
  return {
    mode: "domain",
    scope: typeof params.scope === "string" ? params.scope : "all",
    currency: params.currency === "USD" ? "USD" : "KRW",
    fixture: "standard",
    cashAmountKrw: params.cashAmountKrw,
    ...(params.minBuyPct !== undefined ? { minBuyPct: params.minBuyPct } : {}),
    ...(typeof params.pnl === "string" ? { pnl: params.pnl } : {}),
    ...(params.excludeSell !== undefined ? { excludeSell: params.excludeSell } : {}),
    ...(params.analysis !== undefined ? { analysis: params.analysis } : {}),
    ...(params.window !== undefined ? { window: params.window } : {}),
    ...(params.recordPeriod !== undefined ? { recordPeriod: params.recordPeriod } : {}),
    ...(params.marketSteps !== undefined ? { marketSteps: params.marketSteps } : {}),
    ...(params.model !== undefined ? { model: params.model } : {}),
    ...(params.horizon !== undefined ? { horizon: params.horizon } : {}),
    ...(params.end !== undefined ? { end: params.end } : {}),
    ...(params.run !== undefined ? { run: params.run } : {}),
  };
}
export function domainQueryContext(query: string) {
  const search = new URLSearchParams(query);
  const params: Params = {};
  for (const key of [
    "mode",
    "scope",
    "currency",
    "account",
    "fixture",
    "cashAmountKrw",
    "minBuyPct",
    "excludeSell",
    "pnl",
    "analysis",
    "window",
    "recordPeriod",
    "marketSteps",
    "model",
    "horizon",
    "end",
    "run",
  ]) {
    const values = search.getAll(key);
    params[key] = values.length === 1 ? values[0] : values.length ? values : undefined;
  }
  return domainContext(params);
}
export function domainQueryValid(params: Params) {
  return (
    params.mode === "domain" &&
    params.fixture === undefined &&
    (params.currency === undefined || params.currency === "KRW" || params.currency === "USD") &&
    (params.scope === undefined ||
      (typeof params.scope === "string" &&
        params.scope.length > 0 &&
        params.scope === params.scope.trim())) &&
    params.account === undefined
  );
}
export async function readBetaDomain(params: Params, ports: BetaReadPorts): Promise<DomainRead> {
  const context = domainContext(params);
  let admittedScopes: NonNullable<DomainRead["view"]["domain"]>["scopes"] = [];
  const failed = (state: "unavailable" | "unauthorized", message: string) => ({
    context,
    view: {
      ...blankDomainView(state, message),
      domain: { ...blankDomainView(state, message).domain!, scopes: admittedScopes },
    },
  });
  if (!domainQueryValid(params)) return failed("unauthorized", "조회 조건이 올바르지 않습니다");
  try {
    const session = await ports.session();
    if (!session.ok)
      return failed(
        session.failure.httpStatus === 401 || session.failure.httpStatus === 403
          ? "unauthorized"
          : "unavailable",
        "사용자와 소유권 확인 전 · 조회하지 않음",
      );
    const scopeContext = await ports.scopes({
      scope: params.scope,
      account: params.account,
      tenantContext: session.tenantContext,
    });
    if (scopeContext.state !== "ready")
      return failed("unavailable", "소유 범위를 확인할 수 없습니다");
    admittedScopes = scopeContext.catalog.scopes.map((s) => ({
      key: s.key,
      label: s.label,
      detail:
        s.kind === "all" ? "소유 범위 전체" : s.kind === "account" ? "소유 계좌" : "소유 분석 범위",
    }));
    if (scopeContext.resolution.state !== "resolved")
      return failed("unauthorized", "허용되지 않은 조회 범위 · 전체 자산으로 대체하지 않음");
    const now = ports.now?.() ?? new Date();
    const serviceDate = resolveSnapshotCycle(now).snapshotDate;
    const args: ReadArgs = {
      serviceDate,
      scope: scopeContext.resolution.scope,
      analysisScopes: scopeContext.catalog.scopes,
      tenantContext: session.tenantContext,
    };
    // Only the initial valuation shares a cutoff. Recheck the live inputs
    // after a preview, even when both reads happen in the same request.
    const initial = { ...args, asOf: now };
    // Optional planning failure never erases healthy valuation/history/structure reads.
    const targetPromise = ports.targets
      ? Promise.resolve()
          .then(() => ports.targets!(initial))
          .then(
            (value) => ({ value }),
            () => ({ value: null }),
          )
      : Promise.resolve({ value: null });
    const dashboardPromise = ports.dashboard(initial);
    const currentValuePromise = ports.currentValue ? dashboardPromise.then(dashboard=>ports.currentValue!({...args,currency:context.currency,dashboard}))
      .catch(():OriginalCurrentValuePresentation=>({kind:"unavailable"})) : null;
    const heatmapPromise = ports.heatmap
      ? dashboardPromise
          .then((dashboard) => ports.heatmap!({ ...args, dashboard }))
          .catch((error: unknown) => {
            const code =
              typeof error === "object" &&
              error !== null &&
              "code" in error &&
              typeof error.code === "string" &&
              /^[0-9A-Z]{5}$/.test(error.code)
                ? error.code
                : "read_failed";
            console.warn("[beta-heatmap] " + code);
            return unavailableHeatmap(args.scope.key);
          })
      : null;
    const acceptedContext = {
      ...context,
      scope: args.scope.key,
      currency: context.currency as BetaCurrency,
    };
    // The order preview needs the admitted structure and policy, never the chart.
    // Keep both basis checks around the preview while independent reads finish.
    const structurePromise = ports.structure(initial);
    const planningPromise = structurePromise.then(async structure => {
      const input = parseContributionInput(params.cashAmountKrw);
      const before = (await targetPromise).value;
      let targets = before
        ? adaptTargets(before, acceptedContext, serviceDate, structure)
        : unavailableTargets();
      let contribution = initialContribution(acceptedContext, input);
      if (!ports.contribution && contribution.state === "unavailable") {
        contribution = { ...contribution, state: "idle", message: "투자금을 확인한 뒤 계산해 주세요" };
      }
      const saleSelection = parseSaleExclusionKeys(params.excludeSell);
      const minimum = parseMinimumBuyPct(params.minBuyPct);
      const selectionRows =
        before?.status === "ready"
          ? before.rows
              .filter((row) => row.currentValueKrw !== null && row.currentValueKrw > 0)
              .map((row) => ({
                key: row.accountId + ":" + row.assetId,
                label: row.assetName,
                detail: [row.accountName, row.ticker, row.market, row.currency]
                  .filter(Boolean)
                  .join(" · "),
              }))
          : [];
      const pnlSigns: Record<string, ContributionPnlSign> = {};
      const validSigns = params.pnl === undefined || (typeof params.pnl === "string" && params.pnl.split(",").every(entry => {
        const [key, sign, extra] = entry.split("=");
        if (extra !== undefined || (sign !== "gain" && sign !== "loss" && sign !== "flat" && sign !== "nonnegative") || Object.hasOwn(pnlSigns, key) || !selectionRows.some(row => row.key === key)) return false;
        pnlSigns[key] = sign;
        return true;
      }));
      if (!validSigns) contribution = { ...contribution, state: "invalid", message: "손익 선택을 확인해 주세요.", blockers: ["invalid_pnl_sign"] };
      const validSaleSelection =
        saleSelection.ok &&
        saleSelection.keys.every((key) =>
          before?.rows.some((row) => row.accountId + ":" + row.assetId === key),
        );
      if (!validSaleSelection)
        contribution = {
          ...contribution,
          state: "invalid",
          message:
            "매도 제외 선택이 현재 범위와 일치하지 않습니다. 선택을 확인해 다시 계산해 주세요.",
          blockers: ["invalid_sale_exclusions"],
        };
      if (!minimum.ok) contribution = {
        ...contribution, state:"invalid", message:"최소 매수비율은 0~100%에서 소수 둘째 자리까지 입력해 주세요.", blockers:["invalid_minimum_buy_pct"],
      };
      if (
        validSigns && minimum.ok &&
        validSaleSelection &&
        saleSelection.ok &&
        input.state === "ready" &&
        input.amount !== null &&
        context.currency === "KRW" &&
        before &&
        ports.targets &&
        ports.contribution
      ) {
        try {
          const legacyNeeded =
            before.policyValidation.status === "missing" && args.scope.kind === "account";
          const legacyBefore =
            legacyNeeded && ports.legacyPolicy ? await ports.legacyPolicy(args) : null;
          const preview = await ports.contribution({
            ...args,
            ...(params.pnl ? { pnlSigns } : {}),
            cashAmountKrw: input.amount,
            ...(minimum.value !== undefined ? { minimumBuyPct:minimum.value } : {}),
            now,
            ...(saleSelection.ok && saleSelection.keys.length
              ? { excludedSellKeys: saleSelection.keys }
              : {}),
          });
          const [after, legacyAfter] = await Promise.all([
            ports.targets(args),
            legacyNeeded && ports.legacyPolicy ? ports.legacyPolicy(args) : null,
          ]);
          contribution = adaptContribution({
            preview,
            before,
            after,
            legacyBefore,
            legacyAfter,
            targets,
            context: acceptedContext,
            serviceDate,
            input,
          });
          if (contribution.blockers.includes("planning_basis_changed"))
            targets = unavailableTargets("조회 중 정책·평가 근거 변경 · 새 조회 필요");
        } catch {
          contribution = {
            ...contribution,
            state: "unavailable",
            message: "추가 투자 조회 실패 · 기존 평가 읽기는 유지합니다",
          };
        }
      }
      return { targets, contribution: { ...contribution, selectionRows,
        orderOptions: before?.status === "ready" ? buildContributionOrderOptions(before) : [],
      } };
    });
    const results = await Promise.allSettled([
      dashboardPromise,
      structurePromise,
      ports.history?.({ ...args, currency: context.currency }) ?? null,
      planningPromise,
    ]);
    if (results.some((r) => r.status !== "fulfilled"))
      return failed("unavailable", "읽기 조회 실패 · 예시로 대체하지 않음");
    const dashboard = (results[0] as PromiseFulfilledResult<DashboardData>).value;
    const structure = (results[1] as PromiseFulfilledResult<PortfolioStructureResult>).value;
    const history = (results[2] as PromiseFulfilledResult<BetaHistoryRead | null>).value;
    const view = adaptBetaRead({ dashboard, structure, history, context: acceptedContext });
    view.domain = {
      ...view.domain!,
      ...(currentValuePromise ? {currentValuePresentation:alignCurrentValueWithReview(await currentValuePromise, view.domain?.accountHistoryReview)} : {}),
      planning: await planningPromise,
    };
    const review = view.domain.accountHistoryReview;
    const reviewedCurrentMovement = projectReviewedCurrentMovement(view);
    if (reviewedCurrentMovement) view.domain.reviewedCurrentMovement = reviewedCurrentMovement;
    if (heatmapPromise) {
      const {heatmap, impacts} = projectReviewedHeatmap(await heatmapPromise, review, reviewedCurrentMovement);
      view.domain.heatmap = heatmap;
      if (impacts.length) view.domain.reviewedDailyImpact = impacts;
    }
    if (review) view.domain.accountHistoryReview = {
      ...review, points: review.points.map(({date, valueKrw, dailyReturnPct, returnPct, segment, estimated}) =>
        ({date, valueKrw, dailyReturnPct, returnPct, segment, estimated})),
    };
    // Identity never goes to the client. Scope/currency/input are request-local; no cross-user cache.
    return { context: acceptedContext, view, serviceDate };
  } catch {
    return failed("unavailable", "읽기 조회 실패 · 예시로 대체하지 않음");
  }
}
