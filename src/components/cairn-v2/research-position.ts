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
type AssetFilters = {
  key:string; tab:"holdings"|"targets"|"groups"; searching:boolean; query:string; sort:string; expanded:string|null;
  groupSelection?:string; openGroups?:string[];
};
export class ResearchPosition {
  risk?: { key: string; period: number; pair: string[]; down: boolean; signed: boolean };
  saveRisk(value: NonNullable<ResearchPosition["risk"]>) { this.risk = value; }
  future?: PathPosition;
  past?: PastPosition;
  private assets = new Map<string, AssetFilters>();
  saveAssets(filters: AssetFilters) {
    this.assets.delete(filters.key);
    this.assets.set(filters.key, filters);
    if (this.assets.size > 8) this.assets.delete(this.assets.keys().next().value!);
  }
  assetFilters(key:string) { return this.assets.get(key); }
  private scroll: Partial<Record<List,{key:string; y:number}>> = {};
  private destination?: List;
  private pages = new Map<string,number>();
  leave(key:string, y:number) {
    this.pages.delete(key);
    this.pages.set(key,y);
    if (this.pages.size>16) this.pages.delete(this.pages.keys().next().value!);
  }
  take(key:string) {
    const y=this.pages.get(key);
    this.pages.delete(key);
    return y;
  }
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
