"use client";

import { useSyncExternalStore } from "react";
import { FactList, InfoDisclosure } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import type { AccountsRow } from "@/lib/cairn-v2/account-contract";

type Evidence = Pick<AccountsRow, "activeHoldingCount" | "openGroupReferenceCount" | "updatedAt">;
const subscribe = () => () => {};
const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const serverZone = () => "Asia/Seoul";

export function AccountReferences({account}: {account: Evidence}) {
  const {t}=useI18n();
  const records=account.activeHoldingCount;
  const groups=account.openGroupReferenceCount;
  return <FactList rows={[
    {label:t("보관되지 않은 보유 기록","Unarchived holding records"), value:t(`${records}건 · 수량 0 포함`,`${records} records · includes zero quantity`)},
    {label:t("연결이 끝나지 않은 그룹","Groups with unexpired links"), value:t(`${groups}개`,`${groups} groups`)},
  ]}/>;
}

// Use identical punctuation and a 24-hour clock on the server and on the device.
function localTime(time: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-GB", {timeZone, year:"numeric", month:"2-digit",
    day:"2-digit", hour:"2-digit", minute:"2-digit", hourCycle:"h23"}).formatToParts(time);
  const {year, month, day, hour, minute} = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${year}.${month}.${day} ${hour}:${minute} · ${timeZone}`;
}

export function AccountEvidence({account, includeReferences=true}: {account: Evidence; includeReferences?: boolean}) {
  const {t}=useI18n();
  const timeZone=useSyncExternalStore(subscribe,localZone,serverZone);
  const time=Date.parse(account.updatedAt);
  return <InfoDisclosure summary={t("계좌 기록 근거","Account record details")}>
    {includeReferences && <AccountReferences account={account}/>}
    {account.openGroupReferenceCount>0 && <p>{t("시작 예정인 연결과 보관한 그룹도 포함될 수 있어요.","Links scheduled to start and archived groups may be included.")}</p>}
    <FactList rows={[{label:t("마지막 변경","Last updated"), value:Number.isFinite(time)
      ? <time dateTime={account.updatedAt}>{localTime(time, timeZone)}</time>
      : t("확인 전","Unavailable")}]} />
    <InfoDisclosure summary={t("원본 시각","Original timestamp")}>{account.updatedAt}</InfoDisclosure>
  </InfoDisclosure>;
}
