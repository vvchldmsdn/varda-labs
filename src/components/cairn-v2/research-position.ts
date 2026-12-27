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
type AssetFilters = {key:string; tab:"holdings"|"targets"; searching:boolean; query:string; sort:string; expanded:string|null};
export class ResearchPosition {
  risk?: { key: string; period: number; pair: string[]; down: boolean; signed: boolean };
  saveRisk(value: NonNullable<ResearchPosition["risk"]>) { this.risk = value; }
  future?: PathPosition;
  past?: PastPosition;
  private assets?: AssetFilters;
  saveAssets(filters: AssetFilters) { this.assets=filters; }
  assetFilters(key:string) { return this.assets?.key===key ? this.assets : undefined; }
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
    const saved=this.scroll[list];
    if (saved?.key!==key) return;
    this.destination=undefined;
    return saved.y;
  }
}
export const PositionContext = createContext<{memory?:ResearchPosition; key:string} | null>(null);
