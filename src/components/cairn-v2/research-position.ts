"use client";

import { createContext } from "react";
import type { useVisitSlot } from "./visit-context";

// Only UI coordinates live for the lifetime of the beta layout. Research
// chart selections use the shorter, authorized visit lifetime.
type List = "records" | "assets";
type AssetFilters = {
  key:string; tab:"holdings"|"targets"|"groups"; searching:boolean; query:string; sort:string; expanded:string|null;
  groupSelection?:string; openGroups?:string[];
};
export type RiskMetric = "share" | "gap" | "volatility" | "signed";
export class ResearchPosition {
  risk?: { key: string; period: number; pair: string[]; down: boolean; signed: boolean; comparison?: "gap" | "volatility" };
  saveRisk(value: NonNullable<ResearchPosition["risk"]>) { this.risk = value; }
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
export type PathPosition = {
  key: string;
  pathIndex: number | null;
  step: number | null;
  mode: "band" | "paths";
  unit: "index" | "return";
};
export const PositionContext = createContext<{
  key: string;
  slot: ReturnType<typeof useVisitSlot<PathPosition>>;
} | null>(null);
