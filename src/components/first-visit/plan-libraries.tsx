"use client";
import { useState } from "react";
import { PlanLibrary } from "./plan-library";
import { QuickPortfolioLibrary } from "./quick-portfolio-library";
export function PlanLibraries({ draftOwner, adoptPlan, localAuthDisabled, showTour = true }: { draftOwner?: string; adoptPlan?: boolean; localAuthDisabled: boolean; showTour?: boolean }) {
  const [hasQuickPortfolio, setHasQuickPortfolio] = useState(false);
  return <><QuickPortfolioLibrary draftOwner={draftOwner} localAuthDisabled={localAuthDisabled} onVisibility={setHasQuickPortfolio} /><PlanLibrary adoptPlan={adoptPlan} draftOwner={draftOwner} localAuthDisabled={localAuthDisabled} hideEmpty={hasQuickPortfolio} showTour={showTour} /></>;
}
