"use client";

import { useState } from "react";
import { Checkbox, Field } from "@/components/cairn-ui";
import { contributionBuyHoldKey } from "@/lib/contribution-buy-hold";

type Row = {accountId?: string; assetId?: string; market: string; currency: string; ticker: string | null; buyHold?: boolean};
type Flags = Record<string, boolean>;
const keyOf = (row: Row) => JSON.stringify([row.accountId, contributionBuyHoldKey({...row, assetId: row.assetId ?? ""})]);

export function useTargetBuyHolds() {
  const [edits, setEdits] = useState<Flags>({});
  const [saved, setSaved] = useState<Flags>({});
  const savedValue = (row: Row) => saved[keyOf(row)] ?? row.buyHold ?? false;
  return {
    changed: Object.keys(edits).length > 0,
    discard(row: Row) {
      setEdits(previous => {
        const next = {...previous};
        delete next[keyOf(row)];
        return next;
      });
    },
    reset: () => setEdits({}),
    commit: () => { setSaved(previous => ({...previous, ...edits})); setEdits({}); },
    field(row: Row) {
      const key = keyOf(row);
      return {
        checked: edits[key] ?? savedValue(row),
        edit: edits[key],
        onChange(value: boolean) {
          setEdits(previous => {
            const next = {...previous};
            if (value === savedValue(row)) delete next[key];
            else next[key] = value;
            return next;
          });
        },
      };
    },
  };
}

export function TargetBuyHoldField({checked, edit, onChange, index, disabled, label}: ReturnType<ReturnType<typeof useTargetBuyHolds>["field"]> & {index:number; disabled:boolean; label:string}) {
  return <Field>
    <Checkbox checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} /> {label}
    {edit !== undefined && <input type="hidden" name={`buyHold:${index}`} value={String(edit)} />}
  </Field>;
}
