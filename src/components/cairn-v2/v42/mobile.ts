"use client";

import { useV38Mobile } from "../use-v38-mobile";

// Rebuild with NEXT_PUBLIC_CAIRN_MOBILE=legacy to compare with the previous beta.
export function useV42() {
  return useV38Mobile() === true && process.env.NEXT_PUBLIC_CAIRN_MOBILE !== "legacy";
}
