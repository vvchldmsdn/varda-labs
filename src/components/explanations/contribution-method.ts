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
    ko: "목표 비중보다 커진 종목의 매도액을 구한 뒤, 새 돈과 재투자할 매도대금을 목표 부족액에 배분합니다. 수익 실현 등으로 보관할 매도대금은 현금으로 남습니다. 아래 예시는 가상 금액입니다.",
    en: "Calculate sales of overweight holdings, then allocate new money and reinvested proceeds across target shortfalls. Set aside the proceeds designated for cash. The examples use hypothetical amounts.",
  },
  sections: [
    {
      id: "drift-and-trim",
      title: { ko: "1. 목표보다 커진 종목을 줄입니다", en: "1. Trim eligible overweight positions" },
      lead: {
        ko: "신규 투자금과 목표 0% 종목의 재투자 가능 매도대금을 목표 부족액에 먼저 가배분합니다. 이때도 목표 대비 비중이 12% 이상 초과한 종목은 부분매도를 검토합니다. 사용자가 매도 제외한 종목은 보유합니다.",
        en: "First project how new cash and reinvestable proceeds from explicit zero-target exits would fill target gaps. Consider trimming holdings whose projected weights still exceed their targets by at least 12%. Respect sale exclusions.",
      },
      equations: [
        {
          expression: "V = Σvᵢ,  T₀ = V + C,  wᵢ = v′ᵢ / T₀",
          reading: {
            ko: "매도 판단의 기준 총액 T₀는 현재 보유액 V와 신규 투자금 C의 합입니다. 가배분 후 보유액 v′를 이 총액으로 나눠 매도 여부를 판단합니다.",
            en: "For the trim test, add new cash C to opening holdings V, then divide projected holdings v′ by the resulting total T₀.",
          },
        },
        {
          expression: "dᵢ = 100 × (wᵢ − tᵢ) / tᵢ,  uᵢ = 100 × (vᵢ − kᵢ) / kᵢ",
          reading: {
            ko: "t가 양수일 때 드리프트 d를 계산하고, 원가 k가 양수일 때 평가수익률 u를 계산합니다. 가배분 후 22.4%, 목표 20%라면 드리프트는 12%입니다. 비중 차이인 2.4%포인트와 구분합니다.",
            en: "Compute drift d when t is positive, and unrealized return u when cost k is positive. A projected weight of 22.4% against a 20% target gives 12% drift. This differs from the 2.4-percentage-point weight gap.",
          },
        },
        {
          expression: "sᵢ = max(0, floor(vᵢ − 1.05 × tᵢ × T₀))",
          reading: {
            ko: "목표 비중이 있는 부분매도는 가배분 기준 목표액의 105%를 남기고 나머지를 매도합니다. 목표 0% 종목은 전량매도 대상으로 봅니다.",
            en: "Trim an eligible holding to 105% of its post-contribution target and round the sale down to whole KRW. Explicit zero targets call for a full exit at any gain or loss.",
          },
        },
        {
          expression: "pᵢ = vᵢ − sᵢ,  S = A + B,  F = C + A,  T = T₀ − B",
          reading: {
            ko: "매도대금 S 중 재투자할 금액 A만 새 돈 C와 합쳐 매수 재원 F를 구합니다. 보관할 매도대금 B를 뺀 T로 최종 목표액을 계산합니다.",
            en: "Of total sale proceeds S, only recycled proceeds A join new cash C in the buy budget F. Subtract held proceeds B from T₀ to find the final target base T.",
          },
        },
      ],
      symbols: [
        { symbol: "vᵢ, kᵢ, pᵢ", meaning: { ko: "종목 i의 현재 평가액·매입원가·매도 후 보유액, 모두 원화", en: "Current value, cost basis and post-trim value of position i, all in KRW" } },
        { symbol: "wᵢ, tᵢ", meaning: { ko: "가배분 후 비중과 목표비중, 수식에서는 20%를 0.20으로 입력", en: "Projected and target weights; write 20% as 0.20 in the equations" } },
        { symbol: "dᵢ, uᵢ", meaning: { ko: "목표 대비 상대 드리프트와 평가수익률, %", en: "Relative target drift and unrealized return, in percent" } },
        { symbol: "C, A, B, F", meaning: { ko: "신규 투입금·재투자 매도대금·현금 보관 매도대금·매수 재원, 원 단위", en: "New cash, recycled sale proceeds, retained proceeds and buying budget, in whole KRW" } },
        { symbol: "floor(x)", meaning: { ko: "x를 넘지 않는 가장 큰 정수. 양수 금액의 원 미만을 버림", en: "The greatest integer no larger than x; discard fractional KRW for positive amounts" } },
      ],
      figure: {
        kind: "flow",
        caption: { ko: "가상 예시 · 총 보유액 1,000만원, 신규 투입 100만원, 이 종목 목표 20%", en: "Example · KRW 10m holdings, KRW 1m new cash, 20% target for this position" },
        nodes: [
          { label: { ko: "현재 300만원", en: "Current KRW 3m" }, detail: { ko: "비중 30% · 원가 350만원", en: "30% weight · KRW 3.5m cost" } },
          { label: { ko: "69만원 매도", en: "Sell KRW 690,000" }, detail: { ko: "가배분 후 드리프트 36.36% · 평가수익률 −14.29%", en: "36.36% projected drift · −14.29% unrealized return" } },
          { label: { ko: "231만원 유지", en: "Retain: KRW 2.31m" }, detail: { ko: "1,100만원 × 20% × 105%", en: "KRW 11m × 20% × 105%" } },
        ],
      },
      example: {
        ko: "다른 매도가 없다면 매수 재원은 100만원 + 69만원 = 169만원입니다. 이 종목은 매도액이 양수이므로 같은 계산에서 다시 사지 않습니다. 반대로 새 돈이 충분해 계산된 매도액이 0원이면, 과대비중 조건에 걸렸다는 이유만으로 매수 대상에서 제외하지 않습니다.",
        en: "With no other sales, the buying budget is KRW 1m + KRW 690,000 = KRW 1.69m. This position has a positive sale amount, so it cannot be bought again in this calculation. If sufficient new cash instead makes the calculated sale zero, passing the overweight threshold alone does not exclude it from buying.",
      },
      caveat: {
        ko: "목표 미설정 종목은 전량매도 대상에서 제외합니다. 원가가 불명확한 부분매도 대금은 현금으로 보관합니다. 주문 단계에서 계좌별 현금과 환전 가능 여부, 주문 단위를 확인합니다.",
        en: "An unset target does not trigger an exit. Proceeds from partial sales with unknown cost stay in cash. The order plan checks account balances, available currency conversion and lot sizes.",
      },
    },
    {
      id: "whole-krw-allocation",
      title: { ko: "2. 목표까지 부족한 금액에 비례해 배분합니다", en: "2. Allocate the budget in proportion to target shortfalls" },
      lead: {
        ko: "손실 부분매도와 수익이 확인되지 않은 목표 0% 전량매도 대금은 새 돈과 합쳐 한 번에 배분합니다. 나머지 매도대금은 현금으로 보관합니다. 매도 종목과 목표 0% 종목은 매수 후보에서 제외합니다.",
        en: "Pool new cash with proceeds from loss-making trims and zero-target exits without a confirmed gain. Allocate this pool once, keeping other sale proceeds in cash. Exclude sold holdings and zero targets from purchases.",
      },
      equations: [
        {
          expression: "Dᵢ = max(0, T × tᵢ − pᵢ),  D = ΣDᵢ,  Q = min(F, D)",
          reading: {
            ko: "매수 후보의 부족액 합 D와 재원 F 중 작은 쪽 Q까지만 배분합니다. 부족액 합이 0이면 매수도 0원입니다.",
            en: "Allocate at most Q, the smaller of candidate shortfalls D and available funds F. If total shortfall is zero, all buy amounts are zero.",
          },
        },
        {
          expression: "qᵢ = Q × Dᵢ / D,  capᵢ = floor(Dᵢ)",
          reading: {
            ko: "부족액 비중으로 이상적인 배분액 q를 구하고, 종목별 상한 cap은 부족액의 원 미만을 버려 정합니다.",
            en: "Compute ideal allocation q from each shortfall's share. The position cap is its shortfall rounded down to whole KRW.",
          },
        },
        {
          expression: "aᵢ = min(capᵢ, floor(qᵢ)),  R = floor(Q) − Σaᵢ",
          reading: {
            ko: "먼저 모두 내림합니다. 남은 R원은 q의 소수 부분이 큰 순서로, 상한에 여유가 있는 종목에 1원씩 한 차례 배정합니다. 소수 부분까지 같으면 고정된 배정 식별자 순으로 정하므로 같은 입력은 같은 결과를 냅니다.",
            en: "Round each allocation down first. Distribute the remaining R KRW in one pass, giving one KRW to each position with cap room in descending order of q's fractional remainder. Ties use the stable allocation identifier order, making identical inputs reproducible.",
          },
        },
        {
          expression: "L₀ = F − Σaᵢ",
          reading: {
            ko: "기본 배분액을 합해 재원에서 빼면 이 단계의 잔액 L₀입니다. 이후 종목별 감액과 최소매수비율 보충을 반영해 최종 현금을 계산합니다.",
            en: "Subtract the base buys from available funds to get the balance at this stage. Final cash also reflects each reduction and eligible top-up.",
          },
        },
      ],
      symbols: [
        { symbol: "Dᵢ, D, Q", meaning: { ko: "종목별 부족액·부족액 합·배분 한도, 원화", en: "Position shortfall, total shortfall and deployment limit, in KRW" } },
        { symbol: "qᵢ, capᵢ, aᵢ", meaning: { ko: "이상적 배분액·원 단위 상한·실제 배정액. q만 소수 가능", en: "Ideal allocation, whole-KRW cap and assigned amount; only q may be fractional" } },
        { symbol: "R, L₀", meaning: { ko: "원 단위 배정 전 나머지와 기본 배분 후 잔액", en: "Remainder before one-KRW awards and cash after base allocation" } },
      ],
      figure: {
        kind: "bars",
        caption: { ko: "가상 예시 · 재원 100원, 부족액 A 101원 / B 100원 / C 99원", en: "Example · KRW 100 budget; shortfalls A 101 / B 100 / C 99 KRW" },
        unit: { ko: "원", en: "KRW" },
        rows: [
          { label: { ko: "A · 나머지 1원 추가", en: "A · receives the remaining KRW 1" }, value: 34 },
          { label: { ko: "B", en: "B" }, value: 33 },
          { label: { ko: "C", en: "C" }, value: 33 },
        ],
      },
      example: {
        ko: "부족액 합 300원에서 이상적 배분은 약 33.6667원, 33.3333원, 33원입니다. 모두 33원씩 배정한 뒤 나머지 1원을 A에 주면 34 + 33 + 33 = 100원입니다. 상한의 예로, 재원 10원에 부족액이 0.8원과 2.2원뿐이면 상한은 0원과 2원입니다. 최종 매수는 0원과 2원이며 나머지 8원은 현금입니다.",
        en: "With a total shortfall of KRW 300, ideal amounts are approximately 33.6667, 33.3333 and 33 KRW. Allocate 33 each, then give the remaining KRW 1 to A: 34 + 33 + 33 = 100. For a cap example, a KRW 10 budget with only 0.8 and 2.2 KRW shortfalls has caps of 0 and 2. Final buys are 0 and 2 KRW, leaving KRW 8 in cash.",
      },
      caveat: {
        ko: "종목별 상한은 승인 목표까지의 부족액을 원 단위로 내림한 값입니다. 매수할 수 없는 종목에 부족액이 있으면 계산을 중단합니다.",
        en: "The cap is the whole-KRW shortfall to the approved target. An unbuyable position with a positive shortfall after trimming blocks the plan.",
      },
    },
    {
      id: "ma120-buy-amount",
      title: { ko: "3. 120일선 아래면 이번 매수금액을 줄입니다", en: "3. Reduce this purchase when price is below MA120" },
      lead: {
        ko: "추세 필터와 종목 규칙이 켜져 있으면 최근 120개 관측일의 평균 종가와 현재 가격을 비교합니다. 평균보다 낮으면 방금 계산한 기본 배분액에 종목별 배수를 곱합니다.",
        en: "When both trend rules are enabled, compare the current price with the average of the latest 120 observed closes. Below that average, multiply the holding’s base allocation by its trend multiplier.",
      },
      equations: [
        {
          expression: "MA₁₂₀ = (P₁ + … + P₁₂₀) / 120",
          reading: {
            ko: "비교일 이후의 가격은 제외하고 최근 120개 관측값을 평균냅니다. 120일 달력에 빈 날짜를 채우는 방식은 아닙니다. 비교 가격과 과거 가격의 가격 기준도 확인합니다.",
            en: "Exclude observations after the comparison date and average the latest 120 observations. This is not a 120-calendar-day series filled across missing dates. The comparison price and history must also have an accepted price basis.",
          },
        },
        {
          expression: "gᵢ = max(0, 100 × (1 − Pᵢ / MA₁₂₀))",
          reading: {
            ko: "평균이 10,000원이고 비교 가격이 9,850원이면 평균보다 1.5% 낮습니다. 비교 시세가 168시간보다 오래됐거나 최신 이력 날짜가 7일 넘게 지났으면 감액을 건너뜁니다.",
            en: "A price of KRW 9,850 is 1.5% below a KRW 10,000 average. Skip the reduction if the quote is over 168 hours old or the latest historical date is more than seven days old.",
          },
        },
        {
          expression: "mᵢ = 1 − min(1, gᵢ / 3) × (1 − bᵢ)",
          reading: {
            ko: "평균 바로 아래에서는 1배에서 시작해 3% 아래까지 선형으로 낮춥니다. 3% 이상 아래에서는 분류별 하한 b를 유지합니다. 광범위 지수·배당 우량·기타 0.8배, 대형 성장 0.7배, 테마 0.5배입니다. 금·채권은 1배로 감액에서 제외합니다.",
            en: "Start at 1× just below the average and decrease linearly until price is 3% below it. At or below that point, retain the class floor b: 0.8× for broad indices, dividend quality and other assets; 0.7× for large growth; 0.5× for thematic assets. Gold and bonds remain at 1× and are exempt.",
          },
        },
        {
          expression: "Aᵢ = round(aᵢ × mᵢ)",
          reading: {
            ko: "새 돈과 재투자 매도대금을 합친 기본 배분액에 추세 배수를 곱해 원 단위로 반올림합니다. 이어서 근거가 있는 환율·위험기여 배수를 적용합니다.",
            en: "Apply the trend multiplier to base buys from pooled new money and recycled sales, rounding to whole KRW. Then apply FX and risk contribution multipliers supported by evidence.",
          },
        },
      ],
      symbols: [
        { symbol: "P₁ … P₁₂₀, Pᵢ", meaning: { ko: "과거 120개 종가와 현재 비교 가격. 동일한 가격 단위 사용", en: "The 120 historical closes and current comparison price, in compatible price units" } },
        { symbol: "gᵢ", meaning: { ko: "MA120 아래 거리, % 단위 숫자. 1.5% 아래면 1.5", en: "Distance below MA120 in percent units; use 1.5 for 1.5% below" } },
        { symbol: "bᵢ, mᵢ", meaning: { ko: "자산 분류별 하한 배수와 실제 적용 배수, 단위 없음", en: "The class floor multiplier and the applied multiplier, dimensionless" } },
        { symbol: "aᵢ, Aᵢ", meaning: { ko: "종목의 기본 배분액과 추세 배수를 반영한 금액, 원 단위", en: "Base allocation and amount after the trend multiplier, in whole KRW" } },
      ],
      figure: {
        kind: "bars",
        caption: { ko: "대형 성장 자산의 매수 배수", en: "Buy multiplier for a large-growth holding" },
        unit: { ko: "배", en: "×" },
        rows: [
          { label: { ko: "MA120 이상", en: "At or above MA120" }, value: 1 },
          { label: { ko: "1.5% 아래", en: "1.5% below" }, value: 0.85 },
          { label: { ko: "3% 이상 아래", en: "3% or more below" }, value: 0.7 },
        ],
      },
      example: {
        ko: "대형 성장 종목의 가격이 120일선보다 1.5% 낮으면 배수는 0.85입니다. 기본 배분액이 20만원이면 이번 매수금액은 17만원으로 3만원 줄어듭니다.",
        en: "For a large-growth holding 1.5% below MA120, the multiplier is 0.85. A base allocation of KRW 200,000 becomes KRW 170,000, a KRW 30,000 reduction.",
      },
      caveat: {
        ko: "신규 투자금 100만원, 재투자 매도대금 20만원, 최소매수비율 80%이면 최소 매수 목표는 20만원 + 100만원 × 80% = 100만원입니다. 감액 후 매수가 60만원이면 적격 종목에 최대 40만원을 보충합니다. 감액 비율이 작은 종목부터, 동률이면 목표 부족액이 큰 종목부터 채웁니다.",
        en: "With KRW 1m new cash, KRW 200,000 recycled proceeds and an 80% minimum, the floor is KRW 200,000 + 80% of KRW 1m, or KRW 1m. If reductions leave KRW 600,000, top up eligible holdings by up to KRW 400,000. Favor smaller percentage reductions, then larger target gaps.",
      },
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
          { label: { ko: "기존 현금 인정", en: "Credit existing cash" }, detail: { ko: "현금 중 신규 투입분 20만원", en: "KRW 200,000 cash attributed to new money" } },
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
