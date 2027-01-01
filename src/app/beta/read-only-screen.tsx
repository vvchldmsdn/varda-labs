import type { ReactElement } from "react";
import type { VisitPage } from "@/lib/cairn-v2/visit-memory";
import type { Admission } from "@/lib/cairn-v2/scope-admission";
import { streamScreen } from "./domain-screen";

// For read-only reference lists, never management forms, saved plans or order editors.
export function readOnlyScreen<T extends {state:string;readReceipt:string;readEpoch?:string;serviceDate?:string|null}>(
  page:VisitPage, params:Record<string,string|string[]|undefined>,
  load:(admit?:Admission)=>Promise<T>, render:(read:T)=>ReactElement,
) {
  if (params.mode !== "domain") return load().then(render);
  return streamScreen(page,params,async admit => {
    let displayBinding: string | undefined;
    const read = await load((binding, day) => {
      displayBinding = binding;
      admit(binding,day);
    });
    const screen = render(read);
    const reusable = displayBinding && ["ready","partial","empty","unselected","search-empty"].includes(read.state);
    return {screen,previous:reusable ? {
      displayBinding, serviceDate:read.serviceDate, readReceipt:read.readReceipt, readEpoch:read.readEpoch, content:screen,
    } : null};
  });
}
