import { useI18n } from "@/components/i18n/locale-provider";
import { Button as CairnButton } from "@/components/cairn-ui";
import { useEffect, useRef, useState } from "react";
import { BetaDialog, type ExpansionOrigin } from "./beta-dialog";
import { V16JoinedTabs } from "./v16-joined-tabs";
import { ArrowDownRight, ArrowUpRight, ChartNoAxesCombined, Grid2X2 } from "lucide-react";
import { CairnMark } from "@/components/brand-logo";
import { RecoveryJourneyLink as Link } from "@/components/recovery/recovery-return";
import { investmentDay } from "@/lib/cairn-v2/investment-day";
import { dailyHeading } from "./daily/daily";
import type { BetaContext, BetaCurrency } from "@/lib/cairn-v2/navigation";
import { originalCurrentComposition } from "@/lib/cairn-v2/current-value-presentation";
import { ownedManagementHref } from "@/lib/cairn-v2/owned-management-contract";
import { remainingWorkspaceHref } from "@/lib/cairn-v2/remaining-workspace-contract";
import { displayReadMoney, type BetaView } from "@/lib/cairn-v2/read-contract";
import { instrumentLabel } from "@/lib/instrument-display";
import { Decimal } from "@/lib/money";
import { percentOrNull } from "@/lib/portfolio-math";
import type { HomeAllocationEntry } from "@/components/home/home-allocation";
import { PortfolioAllocationRing } from "./portfolio-allocation-ring";
import { HomeToday } from "./home-today";
import { useReducedEffects } from "./use-home-theme";
import { useBetaExistingCrudAvailable, useBetaReadFreshness } from "./beta-provider";
import type { CardKind } from "./card-definition";
import s from "./v16-home.module.css";

type Open = (kind: CardKind, trigger: HTMLElement) => void;

export function costMetrics(view: BetaView, currency: BetaCurrency) {
  const read = view.domain?.currentValuePresentation;
  if (read?.kind === "tracked") {
    const frame = read.reports[currency].current;
    if (
      !frame?.complete ||
      frame.total === null ||
      !frame.positions.length ||
      frame.positions.some((row) => row.cost === null)
    )
      return null;
    const cost = frame.positions.reduce((sum, row) => sum.add(row.cost!), Decimal.from(0));
    const pnl = Decimal.from(frame.total).sub(cost);
    return { cost: cost.toNumber(), pnl: pnl.toNumber(), pct: percentOrNull(pnl.toNumber(), cost.toNumber()) };
  }
  if (currency !== "KRW" || read?.kind === "unavailable") return null;
  const result = read?.kind === "legacy" ? read.data.investmentReturn : view.domain?.investmentReturn;
  return result ? { cost: result.costKrw, pnl: result.pnlKrw, pct: result.returnPct, estimated: result.costEstimated } : null;
}

function missingPerformanceInputs(view: BetaView, currency: BetaCurrency) {
  const read = view.domain?.currentValuePresentation;
  if (read?.kind === "tracked") {
    const current = read.reports[currency].current;
    const byId = new Map(current?.positions.map(row => [row.id, row]));
    const native = read.evidence.current.positions;
    const valuation = native.filter(row => byId.get(row.id)?.value === null);
    const unrecorded = native.filter(row => row.kind === "holding" && byId.has(row.id) && row.costLots === null);
    const recorded = new Set(unrecorded.map(row => row.id));
    const cost = current?.positions.filter(row => row.value !== null && row.cost === null && !recorded.has(row.id)) ?? [];
    return { valuation, unrecorded, cost, scopeIncomplete: current?.coverage.scopeComplete === false };
  }
  const composition = read?.kind === "legacy" ? originalCurrentComposition(read, currency) : null;
  const valuation = composition?.positions.filter(row => row.value === null) ?? [];
  const result = currency === "KRW" ? read?.kind === "legacy" ? read.data.investmentReturn : view.domain?.investmentReturn : null;
  const cost = result?.rows?.filter(row => row.costKrw === null && !valuation.some(v => v.name === row.name && v.account === row.account && v.ticker === row.ticker)) ?? [];
  return { valuation, unrecorded: [], cost, scopeIncomplete: false };
}

export function PerformanceStrip({ view, currency, context }: { view: BetaView; currency: BetaCurrency; context?: BetaContext }) {
  const { t } = useI18n();
  const canManage = useBetaExistingCrudAvailable() && context?.mode === "domain";
  const freshness = useBetaReadFreshness();
  const [reduced] = useReducedEffects();
  const rolling = useRef<{ stone: HTMLElement; animation: Animation } | null>(null);
  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const reset = () => {
      rolling.current?.animation.cancel();
      rolling.current = null;
    };
    media.addEventListener("change", reset);
    return () => { media.removeEventListener("change", reset); reset(); };
  }, [reduced]);
  const metrics = costMetrics(view, currency);
  const estimated = metrics && "estimated" in metrics && metrics.estimated;
  const gaps = missingPerformanceInputs(view, currency);
  const hasValuationGap = gaps.valuation.length > 0 || gaps.scopeIncomplete;
  const hasCostGap = gaps.unrecorded.length + gaps.cost.length > 0;
  const unavailableLabel = hasValuationGap && hasCostGap ? t("평가액·취득원가 확인 필요", "Valuation and cost basis need review")
    : hasValuationGap ? t("평가액 확인 필요", "Valuation needs review")
    : hasCostGap ? t("취득원가 확인 필요", "Cost basis needs review")
    : t("보유 성과 확인 전", "Holding performance unavailable");
  const single = gaps.unrecorded.length === 1 ? gaps.unrecorded[0] : null;
  const action = canManage && context && (hasCostGap || gaps.valuation.length) ? gaps.unrecorded.length
    ? remainingWorkspaceHref("ledger", context, freshness?.store.pendingEpoch(),
      { action: "cost_basis", accountId: single?.accountId, assetId: single?.id })
    : ownedManagementHref("holdings", context, freshness?.store.pendingEpoch()) : null;
  const [open, setOpen] = useState<ExpansionOrigin | null>(null);
  const [tab, setTab] = useState<"return" | "pnl" | "cost">("return");
  function roll(button: HTMLButtonElement) {
    if (reduced || !matchMedia("(min-width:761px) and (prefers-reduced-motion:no-preference)").matches) return;
    const stone = button.querySelector<HTMLElement>("[data-stone]");
    if (!stone || !stone.getClientRects().length || rolling.current?.stone === stone) return;
    const available = button.getBoundingClientRect().right - parseFloat(getComputedStyle(button).paddingRight) - stone.getBoundingClientRect().left;
    if (available < 22) return;
    rolling.current?.animation.cancel();
    const distance = Math.min(24, Math.floor(available) - 22);
    const angle = distance > 0 ? Math.min(134, 32 + distance * 4.25) : 14;
    const animation = stone.animate([
      { transform: "none", easing: "ease-out" },
      { transform: "translate(-.7px,0) rotate(-7deg)", offset: .13, easing: "cubic-bezier(.2,.65,.2,1)" },
      { transform: `translate(${distance+1}px,-3px) rotate(${angle+9}deg)`, offset: .7, easing: "ease-out" },
      { transform: `translate(${Math.max(0,distance-.35)}px,-1.2px) rotate(${angle-4}deg)`, offset: .86, easing: "ease-out" },
      { transform: `translate(${distance}px,-1.5px) rotate(${angle}deg)` },
    ], { duration: 550, easing: "linear", fill: "forwards" });
    rolling.current = { stone, animation };
  }
  function settle(button: HTMLButtonElement) {
    const active = rolling.current;
    if (!active || !button.contains(active.stone)) return;
    const from = getComputedStyle(active.stone).transform;
    active.animation.cancel();
    const animation = active.stone.animate([
      { transform: from, easing: "cubic-bezier(.24,.7,.24,1)" },
      { transform: "translate(-.7px,0) rotate(-6deg)", offset: .76, easing: "ease-out" },
      { transform: "none" },
    ], { duration: 390, easing: "linear" });
    rolling.current = { stone:active.stone, animation };
    void animation.finished.then(() => {
      if (rolling.current?.animation === animation) rolling.current = null;
    }, () => {});
  }
  const compactWon = (value: number | null | undefined) => currency === "KRW" && value != null && Math.abs(value) >= 100000;
  const amountUnit = (value: number | null | undefined) => currency === "USD" ? "USD" : compactWon(value) ? t("만원", "×10k KRW") : t("원", "KRW");
  const items = [
    {
      key: "return",
      label: t("보유 수익률", "Holding return"),
      value: metrics?.pct,
      unit: "%",
      note: t("현재 보유분의 평가 손익을 취득원가로 나눈 값이에요.", "Unrealized gain or loss divided by the cost of current holdings."),
    },
    {
      key: "pnl",
      label: t("평가 손익", "Unrealized P&L"),
      value: metrics?.pnl,
      unit: amountUnit(metrics?.pnl),
      note: t("현재 평가액에서 보유분의 취득원가를 뺀 값이에요.", "Current value less the acquisition cost of these holdings."),
    },
    {
      key: "cost",
      label: t("매입금액", "Cost basis"),
      value: metrics?.cost,
      unit: amountUnit(metrics?.cost),
      note: t("현재 보유 중인 수량에 해당하는 취득원가예요.", "Acquisition cost of the units currently held."),
    },
  ] as const;
  const active = items.find((item) => item.key === tab)!;
  const format = (value: number | null | undefined, key: typeof tab, compact: boolean) => {
    if (value == null) return "—";
    const scale = compact && key !== "return" && compactWon(value) ? 10000 : 1;
    return (
      (key !== "cost" && value > 0 ? "+" : "") +
      (value / scale).toLocaleString("ko-KR", {
        maximumFractionDigits: scale > 1 ? 1 : key === "return" || currency === "USD" ? 2 : 0,
      })
    );
  };
  return (
    <div className={s.performance}>
      <div>
        {items.map((item) => (
          <CairnButton
            variant="bare"
            type="button"
            key={item.key}
            aria-haspopup="dialog"
            aria-label={t(item.label + " 상세 보기", "View " + item.label + " details") +
              (estimated && item.value != null ? t(" · 추정 원가 포함", " · Includes estimated cost") : "")}
            onPointerEnter={event => {if (event.pointerType === "mouse") roll(event.currentTarget);}}
            onPointerLeave={event => settle(event.currentTarget)}
            onFocus={event => {if (event.currentTarget.matches(":focus-visible")) roll(event.currentTarget);}}
            onBlur={event => settle(event.currentTarget)}
            onClick={(e) => {
              settle(e.currentTarget);
              setTab(item.key);
              setOpen({ trigger: e.currentTarget, rect: e.currentTarget.getBoundingClientRect() });
            }}
          >
            <span className={s.miniLabel}>{item.label}</span>
            <strong className={s.miniValue}>
              <span>{format(item.value, item.key, true)}{item.value != null && <small>{item.unit}</small>}</span>
              <i data-stone aria-hidden />
            </strong>
          </CairnButton>
        ))}
      </div>
      <small>{items.every(item => item.value == null)
        ? unavailableLabel
        : estimated ? t("보유 성과 · 추정 원가 포함", "Holdings · Includes estimated cost")
          : t("현재 보유분의 성과", "Holding performance")}</small>
      {open && (
        <BetaDialog v16 homeMotion origin={open} label={t("현재 보유분의 성과", "Holding performance")} onClosed={() => setOpen(null)}>
          <V16JoinedTabs label={t("보유 성과 보기", "Performance metric")} items={items} value={tab} onChange={setTab}>
            <div className={s.stockDetail}>
              <span>{active.label}</span>
              <strong>
                {format(active.value, tab, false)}{" "}
                {active.value == null ? "" : tab === "return" ? "%" : currency === "KRW" ? t("원", "KRW") : "USD"}
              </strong>
              <p>{active.value == null ? unavailableLabel : estimated
                ? t("추정 원가 포함 · 수수료와 세금 제외", "Includes estimated cost · before fees and taxes") : active.note}</p>
              {active.value == null && <>
                {metrics?.cost === 0 && tab === "return" && <p>{t("취득원가가 0원이면 보유 수익률을 계산할 수 없어요.", "A holding return needs a nonzero cost basis.")}</p>}
                {gaps.scopeIncomplete && <p>{t("조회 범위의 전체 보유 내역을 확인하지 못했어요.", "The full holdings in this scope could not be confirmed.")}</p>}
                {gaps.valuation.length > 0 && <p>{t(`평가액 확인 필요 ${gaps.valuation.length}건`, `${gaps.valuation.length} valuations need review`)} · {gaps.valuation.map(row => instrumentLabel(row)).join(", ")}</p>}
                {gaps.unrecorded.length > 0 && <p>{t(`취득원가 미등록 ${gaps.unrecorded.length}건`, `${gaps.unrecorded.length} missing cost records`)} · {gaps.unrecorded.map(row => instrumentLabel(row)).join(", ")}</p>}
                {gaps.cost.length > 0 && <p>{t(`취득원가 근거·환산 확인 ${gaps.cost.length}건`, `${gaps.cost.length} cost records need review`)} · {gaps.cost.map(row => row.name).join(", ")}</p>}
                {action && <Link prefetch={false} className={s.performanceRecovery} href={action}>{gaps.unrecorded.length
                  ? t("취득원가 보완하기", "Complete cost basis records") : t("보유 정보 확인하기", "Review holdings")}</Link>}
              </>}
            </div>
          </V16JoinedTabs>
        </BetaDialog>
      )}
    </div>
  );
}

export function dailyMovements(view: BetaView) {
  if (view.domain && ["loading","unauthorized","unavailable"].includes(view.domain.state)) return [];
  const { market } = investmentDay(view);
  const rows = view.domain
    ? (market?.rows ?? [])
    : view.rows.map((row) => ({ ...row, changeKrw: row.priceMove + row.fxMove, returnPct: percentOrNull(row.priceMove + row.fxMove, row.valueKrw - row.priceMove - row.fxMove) }));
  return [...rows];
}

export function rankedDailyMovements(view: BetaView) {
  return dailyMovements(view).sort((a, b) => b.changeKrw - a.changeKrw);
}

export function DailySummary({ view, currency, context, open }: { view: BetaView; currency: BetaCurrency; context: BetaContext; open: Open }) {
  const { t } = useI18n();
  const day = investmentDay(view);
  return (
      <section className={`${s.stat} ${s.daySummary}`} data-beta-card="today">
        <div className={s.statTop}>
          <ChartNoAxesCombined aria-hidden />
          <CairnButton
            variant="bare"
            aria-label={t("오늘의 변동 기여율 상세", "View daily change details")}
            data-expand
            onClick={(e) => open("today", e.currentTarget)}
          >
            <ArrowUpRight />
          </CairnButton>
        </div>
        <h2>
          <CairnButton variant="bare" onClick={(e) => open("today", e.currentTarget)}>
            {dailyHeading(day, t)}
          </CairnButton>
        </h2>
        <HomeToday view={view} currency={currency} context={context} />
      </section>
  );
}

export function ContributorCard({ view, currency, open }: { view: BetaView; currency: BetaCurrency; open: Open }) {
  const { t } = useI18n();
  const ranked = rankedDailyMovements(view);
  const high = ranked[0]?.changeKrw > 0 ? ranked[0] : null;
  const last = ranked.at(-1);
  const low = last && last.changeKrw < 0 ? last : null;
  return (
    <div className={s.stats}>
      <section className={s.stat} data-beta-card="today-contributors">
        <div className={s.statTop}>
          <Grid2X2 aria-hidden />
          <CairnButton
            variant="bare"
            aria-label={t("오늘의 기여 종목 상세 보기", "View daily contributors")}
            onClick={(e) => open("contributors", e.currentTarget)}
          >
            <span className={s.mobileOnly}>{t("기여 상세", "Details")}</span>
            <ArrowUpRight />
          </CairnButton>
        </div>
        <h2>
          <CairnButton variant="bare" onClick={(e) => open("contributors", e.currentTarget)}>
            {t("오늘의 기여", "Daily contributors")}
          </CairnButton>
        </h2>
        <div className={s.leaders}>
          {(
            [
              [t("상승 기여", "Top gainer"), high],
              [t("하락 기여", "Top decliner"), low],
            ] as const
          ).map(([label, row], idx) => (
            <div key={label}>
              <span>
                {idx ? <ArrowDownRight /> : <ArrowUpRight />}
                {label}
              </span>
              <strong>{row ? instrumentLabel(row) : "—"}</strong>
              {row && (
                <small>
                  {displayReadMoney(view, row.changeKrw, currency, true, "dashboard")}{" "}
                  {currency === "KRW" ? t("원", "KRW") : "USD"}
                </small>
              )}
            </div>
          ))}
        </div>
        <small className={s.fine}>{t("보유 종목의 가격·환율 영향", "Price and FX effects on holdings")}</small>
      </section>
    </div>
  );
}

export function StructureCard({
  entries,
  count,
  account,
  note,
  active,
  onSelect,
  open,
}: {
  entries: HomeAllocationEntry[];
  count: number | null;
  account: string;
  note: string | null;
  active?: string;
  onSelect: (key: string) => void;
  open: Open;
}) {
  const { t } = useI18n();
  return (
    <section className={s.structure} data-beta-card="structure">
      <div className={s.featureTitle}>
        <i>
          <CairnMark data-structure-stones />
        </i>
        <div>
          <h3>{t("포트 구조", "Allocation")}</h3>
          <small>{account}</small>
        </div>
        <CairnButton
          variant="bare"
          type="button"
          data-expand
          aria-label={t("포트 구조 확대", "View allocation details")}
          onClick={(e) => open("structure", e.currentTarget)}
        >
          <ArrowUpRight />
        </CairnButton>
      </div>
      <div className={s.structureVisual}>
        <div>
          <span>{t("보유 자산", "Holdings")}</span>
          <strong>{count ?? "—"}</strong>
          <small>{count === null ? t("수량 확인 전", "Count unavailable") : t("개 보유", "positions")}</small>
        </div>
        {entries.length > 0 && (
          <div className={s.ring}>
            <PortfolioAllocationRing
              entries={entries}
              selectedKey={active ?? entries[0].key}
              onSelect={onSelect}
              compositionOnly
              showHint={false}
            />
          </div>
        )}
      </div>
      {note && <small>{note}</small>}
      <div className={s.miniLegend}>
        {entries.slice(0, 3).map((row) => (
          <CairnButton
            variant="bare"
            type="button"
            key={row.key}
            aria-pressed={active === row.key}
            onClick={() => onSelect(row.key)}
          >
            <i style={{ background: row.color }} />
            {row.name}
          </CairnButton>
        ))}
      </div>
      <CairnButton
        variant="bare"
        type="button"
        className={s.structureFoot}
        onClick={(e) => open("structure", e.currentTarget)}
      >
        <span>{t("현재 · 목표", "Current · Target")}</span>
        <b>{t("내 포트 살펴보기", "Explore allocation")}</b>
      </CairnButton>
    </section>
  );
}
