# Explainable contribution policy completion

This completes the additional-contribution policy on top of the presentation UI merged in PR #160. The original dirty `codex/analysis-holding-authority` worktree remains preserved. The current master already contains a first implementation of that policy, so integration extends the connected implementation instead of replacing it with the older page/query copies.

## Fixed targets and minimum purchase principal (v10)

Fix target amounts at current invested value plus this input budget. Size permitted exits and ordinary trims against that base. Combine the input with net proceeds from sized sales. Price and FX signals shape eligible purchases once. Fit quantities under fixed headroom and account funding, prioritizing the principal floor (net proceeds plus the minimum ratio times the input), then the preferred total, allocation and cost. Fees share the budget and do not count toward the floor. Timing splits preserve the combined basket. Show actual weights from projected quantities, even when they exceed ordinary target percentages. Unused amounts apply only to this plan. Bounded searches report their limitation. Historical receipts retain their policy version.

## Planned targets for existing holdings (v9, historical)

Each candidate fixes target amounts after choosing the new budget and modeling net sales. Remaining investments use those amounts throughout lot sizing. Eligible holdings with a zero initial allocation can absorb unused funds within their planned headroom. Final weights use actual projected quantities and can differ from target. An initial portfolio or complete replacement retains the strict actual-weight check. Earlier saved calculations retain their original policy version.

## Input budget and rebalancing (v8, December 2, 2026, historical)

Start with the entered budget and current investment values. Compute reference gaps at holdings plus the full input, apply the existing quantitative preferences, then top up toward the configured minimum within eligible gaps. This gives the planned new budget before proceeds. Missing active signals cannot give a holding priority over verified peers. A persistent, account-specific buy hold prevents purchases at every stage and preserves targets and sale exclusions.

An explicit zero target requests liquidation, even without buyers. Ordinary trims require relative excess strictly above 12% and aim to retain 105% of target. A larger input allocation may avoid a whole ordinary trim if costs and final sized holdings pass the checks. Remaining ordinary trims depend on reinvestment capacity. The input budget is counted once. Net proceeds fund purchases inside the plan, independent of the seller's unrealized P&L.

The amount preview uses capped gap-proportional allocations. At equal preference, top-ups share remaining room proportionally. The order estimate checks trading increments, configured fees, settlement timing and account-specific FX funding, then verifies purchased positions against the total value of the actual projected quantities. Unused funds include unspent exit proceeds. No amount is carried to another calculation. Blank fees are explicitly excluded, and FX spread and taxes are outside the estimate.

## Previous calculation policy (v7, November 30, 2026)

A zero contribution runs the same calculation. The engine first provisionally distributes new money and proceeds from explicit 0% exits whose gain is not confirmed (loss, flat or unknown), respecting exclusions and sellable quantities across target gaps. It checks the 12% relative overweight threshold on the resulting weights. The denominator is the opening portfolio value plus new money. An unset target cannot trigger an exit. The 105% landing point and user sale exclusions apply to partial trims.

Loss-making partial sales and zero-target exits with a loss, a flat return or an unknown return supply reinvestment proceeds (A). Retain the entire proceeds of confirmed profitable exits and all other partial sales as cash (B). A user-selected gain or loss overrides the automatic sign for the run. The final target base is opening holdings plus new funds minus retained proceeds. Allocate new money and A together against these target shortfalls. Apply MA120, measured FX exposure and risk contribution to the pooled allocation. The minimum buy target is all reinvestment proceeds plus the chosen percentage of new money. Top-ups favor smaller percentage reductions, then larger remaining eligible gaps. Post-plan holding weights use invested holdings only.

For A sales, order sizing compares eligible KRW and USD lots together within the same brokerage account. It maximizes investable principal within target gaps. When candidates charge the same fees and leave the same won and cent balances in each funding pool, a sub-won difference from FX conversion yields to the basket closer to the strategy allocation. A positive feasible buy permits the sale even when some proceeds remain. Show this remainder separately from the ordinary strategy reserve. Lot sizing uses a bounded search with a feasible fallback for large candidate sets. Plans are also marked approximate when settlement wallets compete for the same spending limit. A cash transfer between accounts is outside the plan.

Home and detail read one order result. Immediate orders can use available cash. Settlement orders may use reinvested proceeds and reserved contributions once the sales settle. Purchases, fees, retained proceeds and unspent buy funds are reported distinctly. The retained proceeds do not fund either order phase.

An account can fund orders in either currency using the current portfolio valuation rate. The main plan sizes the whole basket first, then reports any net currency exchange required after applying existing balances. Exchange never transfers funds across accounts, and pending sale proceeds become available only after settlement. A missing current quote leaves USD orders unpriced. The estimate includes configured trading fees and omits broker FX spreads and conversion fees.

## September 2026 calculation authority (historical)

The source comparison used gyeol-fin's integrated `Portfolio` flow, `CreativeContributionScreen.jsx` and mobile `ContributionScreen.jsx`, and `base44/functions/calcRebalanceRecommendation/entry.ts`. Both original clients refresh live prices and invoke the function with `persist: false`. The old standalone RebalancingCalculator is not the authority.

The user-approved contract takes precedence where it intentionally differs from the original service:

- Targets must total exactly 10,000 basis points. No automatic normalization of saved production targets.
- Drift is measured before adding new cash: `(current weight - target weight) / target weight`. Default threshold is 12%, with an explicit tenant setting including 0% respected.
- A trim requires known positive cost basis and nonnegative unrealized return. The landing value is `(current portfolio value + new cash) × target weight × 1.05`. Original code treated absent cost as zero return; this implementation never uses that as sale eligibility.
- A zero target permits an exit only under the same cost/return requirements. Integer sale amounts are floored, so less than one KRW of valuation may remain. Sale proceeds never exceed holdings.
- Purchase funds are new cash plus calculated sale proceeds. Only holdings with no actual sale and a positive effective target deficit can receive a purchase allocation.
- MA120 target multipliers are broad index 0.8, dividend quality 0.8, large growth 0.7, thematic 0.5, and other 0.8. Gold and bonds are exempt. The first 3% below MA120 is linearly interpolated. Missing/invalid evidence never creates a reduction. Tenant and asset trend switches are respected.
- Purchases are proportional to exact, unrounded effective deficits. Whole KRW are assigned by largest remainder with stable allocation-key tie breaking, bounded by each deficit's whole-KRW amount. Remaining funds stay cash.
- The execution ratio is a reference check against `ceil(funds × ratio / 100)`. It does not force purchases above the effective deficits. A reference shortfall is displayed honestly.
- Currency-entry, risk, regime, news and performance modifiers require separately established evidence. The original service's later top-up loop compensates for those later reductions; it is not applied to this simpler policy. Group or asset overrides without a normalized contract are not invented.
- This is an amount calculation. It does not execute orders or include fees, taxes or brokerage order-size constraints.

## Data and explanation boundaries

All portfolio/settings reads stay in tenant-scoped server queries. Missing fractional-position cost must remain unknown; it must not be added as zero to known whole-share cost. Legacy account fallback must match every valuation/target holding without allowing duplicate instrument entries to overwrite each other. Stable account/asset allocation keys are carried through selection and explanation views.

The logic dialog shows funds, pre-cash drift, post-cash trim basis, MA multiplier, effective deficit, actual purchase/sale and cash. Strategic allocation is an MA-off comparison, never an extra source of purchase funds. A decrease in one holding's purchase amount may be redistributed to another holding and is not labelled cash retention. Weight-change details include sales and unchanged holdings because their denominator also changes with new cash.

## Verification

Pure engine tests cover threshold boundaries, zero-target exits, missing/zero/loss cost, fractional valuations, deterministic allocation, MA classes and interpolation, unavailable evidence, safety bounds and cash conservation. Query integration tests inject read ports while executing the actual query adapter and actual policy engine, including tenant identity and legacy fallback cases. Browser checks exercise the existing presentation layout, calculation completion, scope retention and explanation/flow dialogs. Full tests, lint, production build and deployed HTTP responses are required before release.

September 8, 2026 local verification: all 2,047 tests pass (including 25 engine tests and 18 policy-input/query tests), ESLint passes, and the production build passes. Independent source review found no remaining release blocker. At 1366×768 and 390×844, the main contribution view fits the viewport; its detail dialogs scroll normally. Browser checks confirmed calculation completion, amount preservation across account changes, real sale amounts in weight details, execution-reference shortfall, Escape focus return and zero application console errors/warnings. These browser checks use explicitly marked development fixtures, while integration tests exercise the server query with injected I/O; they do not claim authenticated production portfolio verification. No migration, authentication, dependency or lockfile change is included.
