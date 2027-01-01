import Link from "next/link";
import { useState } from "react";
import { Button, Field, Select } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { groupHoldings, previewGroupSplit, type GroupSplitMode } from "@/lib/cairn-v2/asset-groups";
import { betaHref, betaReadHref, type BetaContext } from "@/lib/cairn-v2/navigation";
import { ownedManagementHref } from "@/lib/cairn-v2/owned-management-contract";
import type { BetaView } from "@/lib/cairn-v2/read-contract";
import type { CurrentInvestmentComposition } from "@/lib/current-investment-composition";
import type { ExpansionOrigin } from "./beta-dialog";
import { mobileAllocationColor } from "./mobile-allocation-palette";
import { useTransientBack } from "./use-transient-back";
import * as holding from "./v16-holding-read";
import css from "./mobile-asset-workspace.module.css";

type Holding = holding.HoldingSummary;
type Translate = ReturnType<typeof useI18n>["t"];
type Scope = { key: string; label: string };
const percent = (n: number | null) => n === null ? "—" : n.toFixed(1) + "%";

export function groupEditorHref(context: BetaContext, epoch: string | null | undefined, scope?: Scope) {
  const url = new URL(ownedManagementHref("groups", context, epoch), "https://beta.invalid");
  url.searchParams.set("groupEditor", scope ? scope.key.slice("portfolio:".length) : "create");
  return url.pathname + url.search + url.hash;
}

export function assetGroupModel(rows: Holding[], view: BetaView, context: BetaContext, t: Translate) {
  const scopes = view.domain?.scopes?.filter(s => s.key.startsWith("portfolio:")) ?? [];
  const membership = view.domain?.currentValuePresentation?.groupKeysByHolding;
  const includesPlans = view.domain?.planning?.targets.rows.some(row => row.plannedOnly);
  const groups = groupHoldings(includesPlans ? rows.map(row => ({ ...row, target: null })) : rows, scopes, membership);
  const unit = rows[0]?.unit ?? "";
  const labels = new Map<string, string>();
  const frequencies = new Map<string, number>();
  for (const row of rows) {
    const symbol = row.name || row.ticker || t("종목 확인 필요","Unknown holding");
    frequencies.set(symbol, (frequencies.get(symbol) ?? 0) + 1);
  }
  for (const row of rows) {
    const symbol = row.name || row.ticker || t("종목 확인 필요","Unknown holding");
    labels.set(row.key, (frequencies.get(symbol) ?? 0) > 1 && row.account ? symbol + " (" + row.account + ")" : symbol);
  }
  const seen = new Set(groups?.flatMap(g => g.scopes.map(s => s.key)));
  const summary = groups?.map((g, index) => {
    const name = g.unknown ? t("소속 확인 전","Membership unknown") : !g.scopes.length ? t("미분류","Ungrouped")
      : g.scopes.map(s => s.label).join(" ∩ ") + (g.exclusive ? t(" 단독", " only") : "");
    const amount = g.rawValue === null ? "—" : g.rawValue.toLocaleString("ko-KR", {
      maximumFractionDigits: context.currency === "KRW" ? 0 : 2,
    }) + unit;
    return { ...g, name, amount, unit, color: mobileAllocationColor(index, g.key, index) };
  }) ?? [];
  return {
    summary, labels, unavailable: groups === null, overlap: summary.some(g => g.scopes.length > 1),
    outside: scopes.filter(s => !seen.has(s.key)),
  };
}

type Model = ReturnType<typeof assetGroupModel>;
type Group = Model["summary"][number];

function Members({ group, labels, currency, open }: {
  group: Group; labels: Model["labels"]; currency: BetaContext["currency"];
  open: (row: Holding, trigger: HTMLElement) => void;
}) {
  const { t } = useI18n();
  const [budget, setBudget] = useState(0);
  const [mode, setMode] = useState<GroupSplitMode>("gap");
  const preview = budget > 0 && currency === "KRW" && group.scopes.length > 0;
  const amounts = preview ? previewGroupSplit(group.members, budget, mode) : null;
  return <>
    <p>
      <span>{group.partial && group.rawValue !== null ? t("확인 소계 ", "Subtotal ") : ""}{group.amount}</span>
      {group.scopes.length > 0 && currency === "KRW" && <Select aria-label={group.name + t(" 배분 기준", " allocation method")}
        value={mode} onChange={e => setMode(e.target.value as GroupSplitMode)}>
        <option value="gap">{t("비중 부족분 우선","Fill shortfalls")}</option>
        <option value="target">{t("목표 비율대로","By target")}</option>
        <option value="equal">{t("동일 금액","Equal amounts")}</option>
      </Select>}
    </p>
    {group.scopes.length > 0 && currency === "KRW" && <Field presentation="bare" className={css.groupSplit}>
      {t("이 그룹에 추가한다면","Add to group")}
      <Select aria-label={group.name + t(" 추가 배분 미리보기"," allocation preview")} value={budget}
        onChange={e => setBudget(Number(e.target.value))}>
        <option value={0}>{t("현재 비중","Current weights")}</option>
        {[50,100,200,500].map(n => <option key={n} value={n * 10000}>{t(n + "만원", (n * 10000).toLocaleString("en-US") + " KRW")}</option>)}
      </Select>
    </Field>}
    {group.members.map((row,i) => <Button variant="bare" key={row.key} type="button" onClick={e => open(row,e.currentTarget)}>
      <span>{labels.get(row.key)}</span>
      <small>{amounts ? <b>{amounts[i] > 0 && "+"}{amounts[i].toLocaleString("ko-KR")}{row.unit}</b> :
        <>{percent(row.weight)} · {t("목표 ","Target ")}{percent(row.target)}</>}</small>
    </Button>)}
    {preview && <small role="status">{amounts
      ? t("소수점 매수 가정 · 그룹 안에서만 나눈 예시예요.","Hypothetical fractional purchases within this group only.")
      : t("평가액과 목표 비중을 확인하거나 동일 금액을 골라 주세요.","Check values and targets or choose equal amounts.")}</small>}
  </>;
}

export function AssetGroups({ model, view, context, epoch, composition, term, rememberList, selectHolding, openGroups, toggleGroup }: {
  model: Model; view: BetaView; context: BetaContext; epoch?: string | null; composition: CurrentInvestmentComposition | null;
  term: string; rememberList: () => void; selectHolding: (key: string) => void;
  openGroups: string[]; toggleGroup: (key: string, open: boolean) => void;
}) {
  const { t } = useI18n();
  const [detail, setDetail] = useState<{ origin: ExpansionOrigin; key: string } | null>(null);
  const dismiss = useTransientBack(!!detail, () => setDetail(null));
  const { summary, labels, unavailable, outside, overlap } = model;
  const match = (value: string | null | undefined) => value?.toLocaleLowerCase().includes(term);
  const visible = summary.filter(g => match(g.name) || g.members.some(r => [r.name,r.fullName,r.ticker,r.account].some(match)));
  const remaining = outside.filter(s => match(s.label));
  function open(row: Holding, trigger: HTMLElement) {
    selectHolding(row.key);
    setDetail({ key: row.key, origin: { trigger, rect: trigger.getBoundingClientRect() } });
  }
  function jump(scope: Scope) {
    return <Link key={scope.key} prefetch={false} onNavigate={rememberList} aria-current={scope.key === context.scope ? "page" : undefined}
      href={betaReadHref(betaHref("/beta/portfolio/structure", { ...context, scope: scope.key }), epoch)}>
      {t(scope.label + " 전체 보기","View all of " + scope.label)}
    </Link>;
  }
  return <div className={css.groups}>
    <p role="status">{unavailable ? t("그룹 구성을 확인할 수 없어요.","Group membership is unavailable.")
      : t("현재 조회 범위 기준 · 목표는 구성 종목의 목표 비중을 모두 확인한 경우에만 합산해요.",
        "Within this scope, targets are summed only if every member has a known target.")}
      {overlap && t(" 여러 그룹에 속한 보유분은 조합별로 한 번만 더했어요."," Shared holdings are counted once per combination.")}
      {composition && !composition.complete && t(" 비중은 확인된 평가액 기준이에요."," Weights use confirmed values.")}
    </p>
    {!visible.length && !remaining.length && term && <p role="status">{t("일치하는 그룹이 없어요.","No matching groups.")}</p>}
    {visible.map(g => <details key={g.key} open={openGroups.includes(g.key)} onToggle={e => toggleGroup(g.key,e.currentTarget.open)}>
      <summary>
        <i aria-hidden style={{ background: g.color }}/>
        <span>{g.name}<small>{g.members.map(r => labels.get(r.key)).join(" · ")}</small></span>
        <strong>{g.partial && g.weight !== null && t("일부 ","Partial ")}{percent(g.weight)}<small>{t("목표 ","Target ")}{percent(g.target)}</small></strong>
        <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.15" aria-hidden><path d="m3 6 5 5 5-5"/></svg>
      </summary>
      <div>
        <Members group={g} labels={labels} currency={context.currency} open={open}/>
        {g.scopes.map(scope => <div key={scope.key}>
          {jump(scope)}
          <Link prefetch={false} onNavigate={rememberList} href={groupEditorHref(context,epoch,scope)}>
            {g.scopes.length > 1 ? t(scope.label + " 편집","Edit " + scope.label) : t("그룹 편집","Edit group")}
          </Link>
        </div>)}
        {!g.scopes.length && <Link prefetch={false} onNavigate={rememberList} href={groupEditorHref(context,epoch)}>
          {t("그룹 만들기","Create group")}
        </Link>}
      </div>
    </details>)}
    {remaining.map(jump)}
    <Link onNavigate={rememberList} prefetch={false} href={ownedManagementHref("groups",context,epoch)}>{t("그룹 관리","Manage groups")}</Link>
    {detail && <holding.HoldingDetailDialog view={view} composition={composition} origin={detail.origin}
      selected={summary.flatMap(g => g.members).find(r => r.key === detail.key)}
      onClosed={() => { if (!dismiss()) setDetail(null); }}/>}
  </div>;
}
