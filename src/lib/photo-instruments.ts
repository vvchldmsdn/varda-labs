/** Aliases only select among actual account securities or suggest a catalog
 * query. A brand or the issuer of a depositary receipt is not a listing. */
const aliases = [
  ["VOO", ["Vanguard S&P 500 ETF", "뱅가드 S&P 500 ETF"], ["뱅가드 S&P 500", "뱅가드 에스앤피 500"]],
  [
    "VXUS",
    ["Vanguard Total International Stock ETF", "뱅가드 토탈 인터내셔널 스톡 ETF"],
    ["뱅가드 토탈 인터내셔널", "뱅가드 토탈 인터내셔널 스톡"],
  ],
  ["SCHD", ["Schwab U.S. Dividend Equity ETF"], ["슈왑 미국 배당주 ETF", "슈왑 US 디비던드 에쿼티 ETF", "슈왑 배당", "슈왑 미국 배당"]],
  ["MSFT", ["Microsoft Corporation", "Microsoft Corp", "마이크로소프트"], ["Microsoft"]],
  [
    "TSM",
    ["TSMC (ADR)", "Taiwan Semiconductor Manufacturing ADR", "타이완 반도체 제조 ADR", "타이완 세미컨덕터 ADR"],
    ["TSMC", "Taiwan Semiconductor Manufacturing", "타이완 반도체", "대만 반도체", "타이완 세미컨덕터"],
  ],
  ["TMDX", ["TransMedics Group", "TransMedics Group Inc", "트랜스메딕스 그룹"], ["트랜스메딕스"]],
  ["069500", ["KODEX 200"], []],
] as const;

const key = (s: string) =>
  s
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[\s.,&·()\[\]_-]/g, "");
export function photoInstrumentHint(label: string) {
  const query = key(label);
  const exact = aliases.filter(([ticker, names]) => [ticker, ...names].some((name) => key(name) === query));
  const suggested = aliases.filter(
    ([, names, partial]) => query.length >= 3 && [...partial, ...names].some((name) => key(name) === query || key(name).includes(query)),
  );
  const candidate = exact.length === 1 ? exact[0] : suggested.length === 1 ? suggested[0] : undefined;
  return { ticker: candidate?.[0], ambiguous: !exact.length && !!suggested.length };
}

type Instrument = { id: string; name: string; ticker?: string | null; market?: string; currency: string };
export function photoCandidates(label: string, holdings: readonly Instrument[]) {
  const names = [label, ...label.split(/\s+[·•]\s+/)].filter(Boolean);
  const hints = names.map((name) => ({ ...photoInstrumentHint(name), name: key(name) }));
  return holdings.flatMap((asset) => {
    const ticker = asset.ticker?.trim().toUpperCase();
    const matches = hints.filter((h) => h.name && (key(asset.name) === h.name || (ticker && (key(ticker) === h.name || h.ticker === ticker))));
    if (!matches.length) return [];
    const exact = matches.some(
      (h) =>
        !h.ambiguous &&
        (!h.ticker ||
          (h.ticker === ticker &&
            (/^\d{6}$/.test(ticker)
              ? asset.currency === "KRW" && (!asset.market || asset.market === "korea")
              : asset.currency === "USD" && (!asset.market || asset.market === "us")))),
    );
    return [{ asset, exact }];
  });
}

export function exactPhotoInstrument(label: string, holdings: readonly Instrument[]) {
  const matches = photoCandidates(label, holdings);
  return matches.length === 1 && matches[0].exact ? matches[0].asset.id : "";
}
