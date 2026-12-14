"use client";

import { createContext } from "react";

// Only UI coordinates live for the lifetime of the beta layout. Never keep a
// portfolio, computed path or a server response across tab navigations.
export type PathPosition = {
  key: string;
  selected: number | null;
  step: number | null;
  mode: "band" | "paths";
  unit: "index" | "return";
};
type List = "records" | "assets";
type PastPosition = { key:string; date:string };
export class ResearchPosition {
  future?: PathPosition;
  past?: PastPosition;
  private scroll: Partial<Record<List,{key:string; y:number}>> = {};
  private destination?: List;
  savePast(value: PastPosition) { this.past = value; }
  saveFuture(value: PathPosition) { this.future = value; }
  navigate(from:string, to:string, key:string, y:number) {
    if (from==="records" || from==="assets") this.scroll[from]={key,y};
    this.destination = to==="records" || to==="assets" ? to : undefined;
  }
  restore(list:string,key:string) {
    if (this.destination!==list || (list!=="records" && list!=="assets")) return;
    this.destination=undefined;
    const saved=this.scroll[list];
    if (saved?.key===key) return saved.y;
  }
}
export const PositionContext = createContext<{memory?:ResearchPosition; key:string} | null>(null);
