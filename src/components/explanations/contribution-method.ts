import type { MethodGuide } from "./method-types";

// Display-only explanation of the connected calculation, not a second engine.
// Authorities: src/lib/additional-contribution-policy-engine.ts,
// additional-contribution-policy-input.ts, moving-average-window.ts,
// additional-contribution-ma120-operational-evidence.ts,
// additional-contribution-cash-reserve.ts, contribution-market-context.ts,
// and components/additional-contribution/contribution-adjustment-panel.tsx.
// Examples below are hypothetical arithmetic, never a user's portfolio result.
export const contributionMethod = {
  title: { ko: "추가투입은 어떻게 계산하나요?", en: "How is a contribution calculated?" },
  intro: {
    ko: "이번 예산을 더해 종목별 목표금액을 정합니다. 매도대금까지 합친 뒤 매수 원금과 주문 수량을 계산합니다. 예시는 수수료가 없는 가상 포트폴리오입니다.",
    en: "Set target values using holdings plus the entered budget, then size purchases with the available input and net proceeds. Examples assume zero fees.",
  },
  sections: [
    {
      id: "new-budget",
      title: {ko:"1. 이번 계획의 목표금액을 고정합니다",en:"1. Fix the target values for this plan"},
      lead: {ko:"현재 투자상품 평가액에 이번 입력금액을 더합니다. 주문 단위 때문에 돈이 남아도 종목별 목표금액은 그대로입니다.",en:"Add the input budget to current invested value. Target amounts stay fixed throughout order sizing."},
      equations:[{expression:"T = C + A,  dᵢ = max(0, T × tᵢ − vᵢ)",reading:{ko:"목표금액과 보유액의 차이만큼 추가로 살 수 있습니다.",en:"A holding can receive purchases up to its target gap."}}],
      symbols:[{symbol:"C, A, tᵢ, vᵢ",meaning:{ko:"현재 투자상품 총액, 이번 입력금액, 목표 비중, 보유 평가액",en:"Current invested value, input budget, target weight and position value"}}],
      figure:{kind:"flow",caption:{ko:"현재 1,000만원에 100만원을 추가하는 예",en:"Adding KRW 1m to KRW 10m invested"},nodes:[
        {label:{ko:"계획 기준액",en:"Planning base"},detail:{ko:"1,100만원",en:"KRW 11m"}},
        {label:{ko:"목표 20%",en:"20% target"},detail:{ko:"220만원",en:"KRW 2.2m"}}]},
      example:{ko:"최종 보유 비중은 실제 예상 수량에 따라 달라집니다.",en:"Final weights are calculated from projected positions."},
      caveat:{ko:"이번 미사용 금액은 다음 계산으로 이월되지 않습니다.",en:"Unused funds belong to this plan only."},
    },
    {
      id: "drift-and-trim",
      title: {ko:"2. 청산과 일반 부분매도를 구분합니다",en:"2. Separate exits from ordinary trims"},
      lead:{ko:"명시적 목표 0%는 청산 의도입니다. 매도 제외를 우선하고, 양수 목표 종목에는 상대 초과율 12% 초과 기준을 적용합니다.",en:"An explicit zero target requests an exit. Respect sale exclusions and apply a strictly greater than 12% relative drift threshold to positive targets."},
      equations:[{expression:"T = C + A,  dᵢ = vᵢ / (T × tᵢ) − 1",reading:{ko:"이번 예산을 더한 계획 기준액으로 드리프트를 계산합니다. 매도 후 선호 잔존액은 목표액의 105%입니다.",en:"Compute drift against planned investment value. A trim aims to retain 105% of the target amount."}}],
      symbols:[{symbol:"A, T",meaning:{ko:"이번 예산과 계획 기준액",en:"Input budget and planning base"}}],
      figure:{kind:"flow",caption:{ko:"목표 20%인 종목",en:"A holding targeting 20%"},nodes:[
        {label:{ko:"22.4%",en:"22.4%"},detail:{ko:"정확히 경계에 있어 유지",en:"Keep at the exact boundary"}},
        {label:{ko:"22.4% 초과",en:"Above 22.4%"},detail:{ko:"부분매도 검토",en:"Consider a partial sale"}},
        {label:{ko:"21%",en:"21%"},detail:{ko:"부분매도 후 선호 비중",en:"Preferred weight after a trim"}}]},
      example:{ko:"기준액 1,100만원에 목표가 20%이고 보유액이 260만원이면 231만원을 남기도록 29만원의 부분매도를 검토합니다.",en:"At a KRW 11m planning base and 20% target, a KRW 2.6m holding can be trimmed by KRW 290,000 to KRW 2.31m."},
      caveat:{ko:"일반 부분매도는 재투자 여력에 맞춰 줄일 수 있습니다. 명시적인 청산은 매수처가 부족해도 검토합니다.",en:"Ordinary trims can shrink to fit reinvestment capacity. Explicit exits are considered even when buyers are unavailable."},
    },
    {
      id:"whole-krw-allocation",
      title:{ko:"3. 주문 수량으로 최소 매수 목표를 검산합니다",en:"3. Check the principal floor using order quantities"},
      lead:{ko:"목표 부족액에 비례해 배분하고 120일선·환율 신호를 한 번 적용합니다. 정수주와 소수점 주문을 함께 비교해 예상 매수 원금의 미달액을 줄입니다.",en:"Allocate by eligible target gaps and apply price and FX preferences once. Compare whole and fractional orders to minimize the principal shortfall."},
      equations:[{expression:"B = A + S,  M = rA + S",reading:{ko:"원금과 비용은 전체 예산 B 안에서 지출하고 최소 매수 목표 M은 원금으로만 채웁니다.",en:"Principal and costs share budget B. Only principal counts toward minimum M."}}],
      symbols:[{symbol:"S, r",meaning:{ko:"예상 순매도대금, 신규 예산의 최소 매수 비율",en:"Estimated net sale proceeds and minimum ratio on the input budget"}}],
      figure:{kind:"bars",caption:{ko:"신규 100만원, 순매도 129만원, 최소 비율 80%",en:"KRW 1m input, KRW 1.29m net proceeds, 80% minimum"},unit:{ko:"만원",en:"KRW 10k"},rows:[
        {label:{ko:"P · 229주",en:"P · 229 shares"},value:91.6},{label:{ko:"Q · 587주",en:"Q · 587 shares"},value:117.4}]},
      example:{ko:"P를 4,000원에 229주, Q를 2,000원에 587주 사는 계획이면 원금은 209만원입니다. 남는 금액은 20만원입니다.",en:"229 shares of P at KRW 4,000 and 587 of Q at KRW 2,000 give KRW 2.09m in principal and KRW 200,000 unused."},
      caveat:{ko:"매수 보류, 종목별 여력, 거래 단위, 계좌별 재원과 비용이 우선합니다. 제한된 탐색으로 구한 주문은 근사 결과로 표시합니다.",en:"Buy holds, purchase caps, trading increments, account funding and costs take precedence. A bounded search can return an approximate plan."},
    },
    {
      id: "assumptions-and-baseline",
      title: { ko: "4. 내 가정은 기본 계산과 분리해 비교합니다", en: "4. Compare your assumptions separately from the baseline" },
      lead: {
        ko: "기본 계획을 두고 신규 투입금 일부를 현금으로 유보하거나 환율이 바뀌었을 때 현재 보유액이 얼마나 변하는지 확인할 수 있습니다.",
        en: "Starting from the base plan, explore a higher cash reserve from the new contribution or a hypothetical exchange-rate change for current holdings.",
      },
      equations: [
        {
          expression: "nᵢ = Bᵢ − Uᵢ,  nL = C − Σnᵢ",
          reading: {
            ko: "최종 매수액 Bᵢ에서 재투자 매도대금 귀속분 Uᵢ를 빼면 종목별 신규 투입분입니다. 신규 투자금에서 그 합을 빼면 신규 자금 중 현금으로 남는 금액입니다.",
            en: "Subtract each buy’s recycled-sale attribution Uᵢ from the final buy Bᵢ to find its new-money portion. Unspent new money equals C less the sum of those portions.",
          },
        },
        {
          expression: "H = floor(C × r / 100),  E = max(0, H − nL)",
          reading: {
            ko: "사용자가 정한 유보 비율 r로 신규 투입금의 최소 현금 목표 H를 구합니다. 이미 현금으로 남은 신규 투입분 nL을 먼저 인정하고 모자란 E만 추가 유보합니다. 실험을 끄면 추가 유보는 0원입니다.",
            en: "Use the chosen reserve percent r to obtain minimum new-cash reserve H. Credit the new cash already left uninvested, nL, before reserving only the missing E. With the experiment disabled, additional reserve is zero.",
          },
        },
        {
          expression: "Σeᵢ = E,  a′ᵢ = Bᵢ − eᵢ,  L′ = L + E",
          reading: {
            ko: "추가 유보액은 각 매수의 신규 투입금 귀속분 n에 비례해 원 단위 최대잔여 방식으로 줄입니다. 각 감액 e는 n을 넘지 않습니다. 매도대금으로 귀속된 매수분과 원래 매도액은 유지하며 다른 종목에 재배분하지 않습니다.",
            en: "Reduce buys by E in proportion to their new-cash-attributed portions n, using whole-KRW largest remainders. Each reduction e is capped at n. Sale-funded buying and original sale amounts stay unchanged, with no redistribution to other positions.",
          },
        },
        {
          expression: "ΔFX = round(VUSD × h / 10,000)",
          reading: {
            ko: "별도 환율 실험은 달러 가격을 고정하고 현재 USD 표시 자산의 원화 평가액에 가정한 환율 변화율을 곱해 원 단위 반올림합니다. 이 값은 위의 매도·매수·유보 계산을 바꾸지 않습니다.",
            en: "The separate FX experiment holds dollar prices fixed, applies the assumed exchange-rate change to the current KRW value of USD-denominated assets, and rounds to whole KRW. It does not change the sale, buy or reserve calculations above.",
          },
        },
      ],
      symbols: [
        { symbol: "nᵢ, nL", meaning: { ko: "기본 매수와 기본 잔여 현금에 귀속된 신규 투입금, 원화", en: "New cash attributed to baseline buys and baseline residual cash, in KRW" } },
        { symbol: "Bᵢ, L", meaning: { ko: "감액과 보충까지 마친 매수금액과 남은 현금, 원화", en: "Buy amount and cash balance after reductions and eligible top-ups, in KRW" } },
        { symbol: "r, H, E", meaning: { ko: "유보 비율(%), 신규 투입금 최소 현금 목표(원), 추가 유보액(원)", en: "Reserve percent, minimum new-cash reserve in KRW, and extra reserve in KRW" } },
        { symbol: "eᵢ, a′ᵢ, L′", meaning: { ko: "종목별 감액·가정 적용 후 매수액·가정 적용 후 현금, 원화", en: "Position reduction, scenario buy amount and scenario cash, in KRW" } },
        { symbol: "VUSD, h, ΔFX", meaning: { ko: "USD 표시 자산의 현재 원화 평가액, 환율 변화 가정(bp), 원화 평가액 차이. 100bp = 1%", en: "Current KRW value of USD-denominated assets, assumed FX move in basis points, and KRW value difference; 100 bp = 1%" } },
      ],
      figure: {
        kind: "flow",
        caption: { ko: "가상 예시 · 신규 100만원 + 재투자 매도대금 40만원, 신규 투입금 50% 유보", en: "Example · KRW 1m new cash plus KRW 400,000 recycled proceeds, reserving 50% of new cash" },
        nodes: [
          { label: { ko: "기본 결과", en: "Baseline" }, detail: { ko: "매수 120만원 · 현금 20만원", en: "Buy KRW 1.2m · cash KRW 200,000" } },
          { label: { ko: "이번 예산 중 미사용액", en: "Unused input budget" }, detail: { ko: "현금 중 신규 투입분 20만원", en: "KRW 200,000 cash attributed to new money" } },
          { label: { ko: "추가 30만원 유보", en: "Reserve another KRW 300,000" }, detail: { ko: "신규 투입금 현금 목표 50만원", en: "KRW 500,000 new-cash reserve target" } },
          { label: { ko: "가정 결과", en: "Scenario" }, detail: { ko: "매수 90만원 · 현금 50만원", en: "Buy KRW 900,000 · cash KRW 500,000" } },
        ],
      },
      example: {
        ko: "위 예시에서 기본 매수 120만원 중 신규 투입금 귀속분은 80만원, 매도대금 귀속분은 40만원입니다. 30만원을 추가 유보하면 신규 투입분 매수만 50만원으로 줄어 총 매수는 90만원이 됩니다. 별개의 환율 예로, 현재 USD 표시 자산이 원화 100만원이고 환율을 +5%(500bp)로 가정하면 달러 가격 고정 시 원화 평가액 차이는 +5만원입니다.",
        en: "In this example, KRW 800,000 of baseline buys is attributed to new cash and KRW 400,000 to sale proceeds. Reserving another KRW 300,000 reduces only new-cash-funded buys to KRW 500,000, leaving total buys of KRW 900,000. As a separate FX example, USD-denominated holdings worth KRW 1m gain KRW 50,000 under an assumed +5% FX move (500 bp), with dollar prices fixed.",
      },
      caveat: {
        ko: "현금 유보 실험은 기본적으로 꺼져 있으며, 저장된 목표비중이나 기본 계산을 덮어쓰지 않습니다. 환율 실험의 범위는 ±20%이며 USD 표시 현재 보유액만 다룹니다. 원화 상장 해외 ETF의 내재 환노출·환헤지·파생상품·매수 후 포트폴리오는 반영하지 않으므로 전체 환위험 수치가 아닙니다. 금리·뉴스 원문 링크와 과거 환율 구간은 참고 정보이며 예측 또는 자동 조정 신호가 아닙니다.",
        en: "The cash-reserve experiment is off by default and does not overwrite saved targets or the baseline. The FX experiment spans ±20% and covers only current USD-denominated holdings. It excludes embedded currency exposure in KRW-listed overseas ETFs, hedges, derivatives and the post-buy portfolio, so it is not total currency risk. Rate/news source links and historical FX ranges are context, not forecasts or automatic adjustment signals.",
      },
    },
  ],
} satisfies MethodGuide;
