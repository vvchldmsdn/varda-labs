"use client";

import { useEffect } from "react";
import { watchMemberClosure } from "@/lib/cairn-v2/clear-private-data";

export function PrivateDataListener() {
  useEffect(watchMemberClosure, []);
  return null;
}
