import { cloneElement, type ReactElement } from "react";
import { DomainScreen } from "@/components/cairn-v2/domain-screen";
import type { DomainRead } from "@/lib/cairn-v2/read-contract";
import { visitKey, type PreviousScreen, type Visit, type VisitPage } from "@/lib/cairn-v2/visit-memory";

type Params = Record<string, string | string[] | undefined>;
type Authorized = (binding: string, serviceDate: string) => void;
type Render = { screen: ReactElement; previous: PreviousScreen | null };

// The server admits the requested scope once, inside the actual page read.
// Only after admission can the client display a previous visit while the
// valuation and history from that same request are still streaming.
export async function streamScreen(
  page: VisitPage, params: Params, load: (authorized: Authorized) => Promise<Render>,
) {
  let admit!: (visit: Visit | null) => void;
  const admission = new Promise<Visit | null>(resolve => { admit = resolve; });
  const result = load((binding, serviceDate) => admit({page, binding, serviceDate, key: visitKey(params)}));
  // Invalid, unavailable and denied reads never call the admission callback.
  void result.then(() => admit(null), () => admit(null));
  return <DomainScreen visit={await admission} result={result}/>;
}

export function streamDomainScreen(
  page: VisitPage, params: Params,
  screen: ReactElement<{ initialContext: DomainRead["context"]; read?: DomainRead }>,
  load: (authorized: Authorized) => Promise<DomainRead>,
) {
  if (params.mode === undefined) return screen;
  return streamScreen(page, params, async authorized => {
    const read = await load(authorized);
    const { readReceipt, readEpoch, displayBinding, serviceDate, context } = read;
    const domain = read.view.domain;
    const reusable = serviceDate && domain && ["ready", "partial", "empty"].includes(domain.state) &&
      domain.valueState !== "unavailable" && domain.currentValuePresentation?.kind !== "unavailable";
    return {
      screen: cloneElement(screen, {initialContext: context, read}),
      // Omit the binding used to fetch secondary evidence and restore drafts.
      previous: reusable ? {readReceipt, readEpoch, displayBinding, serviceDate,
        content: cloneElement(screen, {initialContext: context, read: {...read, displayBinding: undefined, orderOwner: undefined}}),
      } : null,
    };
  });
}
