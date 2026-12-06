import { useI18n } from "@/components/i18n/locale-provider";
import { Button as CairnButton, Input } from "@/components/cairn-ui";
import { useId, useState } from "react";
import { ChevronDown, ChevronRight, Search, X } from "lucide-react";
import { HoldingDetailDialog, HoldingReadStatus, percent, useHoldingRead } from "./v16-holding-read";
export { MobileHomeHoldings, MobileHoldingsDialog } from "./v19-holdings";
import { type CurrentInvestmentComposition } from "@/lib/current-investment-composition";
import { type BetaView } from "@/lib/cairn-v2/read-contract";
import type { BetaCurrency } from "@/lib/cairn-v2/navigation";
import type { ExpansionOrigin } from "./beta-dialog";
import { HomeFlow } from "./v16-home-flow";
import s from "./v16-home.module.css";

export function HomeHoldings({
  view,
  currency,
  composition,
}: {
  view: BetaView;
  currency: BetaCurrency;
  composition: CurrentInvestmentComposition | null;
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState<"holdings" | "flow">("holdings");
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const [detail, setDetail] = useState<{ key: string; origin: ExpansionOrigin } | null>(null);
  const id = useId();
  const { rows, state, count } = useHoldingRead({view, currency, composition});
  const normalized = query.trim().toLocaleLowerCase("ko");
  const match = (...parts: (string | null | undefined)[]) =>
    parts.some((part) => part?.toLocaleLowerCase("ko").includes(normalized));
  const matched = rows.filter((row) => match(row.name, row.fullName, row.ticker, row.account));
  const visible = all || normalized ? matched : matched.slice(0, 5);
  const selected = rows.find((row) => row.key === detail?.key);
  return (
    <section className={s.holdings} aria-label={t("보유 종목과 흐름", "Holdings and performance")}>
      <div className={s.holdingHead}>
        <div className={s.holdingTabs} role="tablist" aria-label={t("종목 보기", "Holding views")} onKeyDown={event => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === "Home" ? "holdings" : event.key === "End" ? "flow" : tab === "flow" ? "holdings" : "flow";
          setTab(next);
          event.currentTarget.querySelector<HTMLButtonElement>('[data-tab="'+next+'"]')?.focus();
        }}>
          <CairnButton
            variant="bare"
            type="button"
            role="tab" id={id+"-holdings"} data-tab="holdings"
            aria-selected={tab === "holdings"} tabIndex={tab === "holdings" ? 0 : -1}
            aria-controls={id}
            onClick={() => setTab("holdings")}
          >
            {t("보유 종목", "Holdings")} <small>{count ?? "—"}</small>
          </CairnButton>
          <CairnButton
            variant="bare"
            type="button"
            role="tab" id={id+"-flow"} data-tab="flow"
            aria-selected={tab === "flow"} tabIndex={tab === "flow" ? 0 : -1}
            aria-controls={id}
            onClick={() => setTab("flow")}
          >
            {t("종목 흐름", "Performance")}
          </CairnButton>
        </div>
        <div className={s.search}>
          <Search />
          <Input
            type="search"
            value={query}
            placeholder={t("종목 검색", "Find a holding")}
            aria-label={t("보유 종목 검색", "Search holdings")}
            aria-controls={id}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <CairnButton variant="bare" type="button" onClick={() => setQuery("")} aria-label={t("검색어 지우기", "Clear search")}>
              <X />
            </CairnButton>
          )}
        </div>
      </div>
      <div id={id} role="tabpanel" aria-labelledby={id+"-"+tab}>
        {tab === "flow" ? (
          <div className={s.flowBody}>
            <HomeFlow key={normalized} view={view} query={normalized} />
          </div>
        ) : !rows.length ? (
          <HoldingReadStatus state={state} className={s.empty}/>
        ) : (
          <>
            <div className={s.tableViewport}>
              <table>
                <thead>
                  <tr>
                    <th>{t("종목", "Holding")}</th>
                    <th>{t("평가액", "Value")}</th>
                    <th>{composition && !composition.complete ? t("소계 내 비중", "Subtotal weight") : t("현재 비중", "Weight")}</th>
                    <th>{t("목표 비중", "Target")}</th>
                    <th aria-label={t("상세 보기", "Details")} />
                  </tr>
                </thead>
                <tbody>
                  {visible.map((row, index) => (
                    <tr
                      key={row.key}
                      onClick={(e) => {
                        const trigger = e.currentTarget.querySelector("button");
                        if (trigger)
                          setDetail({
                            key: row.key,
                            origin: { trigger, rect: e.currentTarget.getBoundingClientRect() },
                          });
                      }}
                    >
                      <th scope="row">
                        <CairnButton variant="bare" type="button" aria-label={t(row.name + " 상세 보기", "View " + row.name + " details")}>
                          <i style={{ background: ["#dce5b8", "#ecdcc6", "#d6e1df", "#e6d9cf", "#dbe1ed"][index % 5] }}>
                            {(row.ticker && !/^\d/.test(row.ticker) ? row.ticker : row.name).slice(0, 1)}
                          </i>
                          <span>
                            <strong>{row.name}</strong>
                            <small>{[row.account, row.market].filter(Boolean).join(" · ")}</small>
                          </span>
                        </CairnButton>
                      </th>
                      <td>{row.amount}</td>
                      <td>
                        <span className={s.weight}>
                          {percent(row.weight)}
                          <i style={{ width: Math.max(0, Math.min(row.weight ?? 0, 100)) + "%" }} />
                        </span>
                      </td>
                      <td>{percent(row.target)}</td>
                      <td>
                        <ChevronRight aria-hidden />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!matched.length && (
              <p role="status" className={s.empty}>{t("검색 결과가 없어요.", "No matching holdings.")}</p>
            )}
            {matched.length > 5 && !normalized && (
              <CairnButton
                variant="bare"
                type="button"
                className={s.more}
                aria-expanded={all}
                onClick={() => setAll(!all)}
              >
                {all ? t("접기", "Show less") : t("전체 " + rows.length + "건 보기", "View all " + rows.length + " holdings")}
                <ChevronDown />
              </CairnButton>
            )}
          </>
        )}
      </div>
      {detail && (
        <HoldingDetailDialog
          origin={detail.origin}
          onClosed={() => setDetail(null)}
          selected={selected} view={view} composition={composition}
        />
      )}
    </section>
  );
}
