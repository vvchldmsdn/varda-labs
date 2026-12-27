import { BetaLoadingScreen } from "@/components/cairn-v2/beta-loading-screen";

// Keep the initial admission fallback and the workspace skeletons. Returning
// to home uses the active link's progress indicator until its fresh read
// commits, avoiding a second full-screen fallback on a fast tab switch.
export default function BetaLoading() {
  return <BetaLoadingScreen />;
}
