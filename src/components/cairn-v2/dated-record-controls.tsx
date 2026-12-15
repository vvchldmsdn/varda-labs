"use client";

import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { Button, DetailHeader, Field, Form, Input } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import styles from "./dated-record-controls.module.css";

export function DatedRecordControls({ title, backHref, date, onChange, onApply, pending, snapshot = false, latestHref }: {
  title: string;
  backHref: string;
  date: string;
  onChange: (date: string) => void;
  onApply: () => void;
  pending: boolean;
  snapshot?: boolean;
  latestHref?: string;
}) {
  const {t}=useI18n();
  return <>
    <Link className={styles.back} prefetch={false} href={backHref}>
      <ChevronLeft size={21} aria-hidden/>{t("히스토리로 돌아가기","Back to history")}
    </Link>
    <DetailHeader title={title}/>
    <Form className={styles.filter} aria-busy={pending} onSubmit={event=>{event.preventDefault();onApply();}}>
      <Field>{snapshot?t("저장 날짜","Snapshot date"):t("기록 날짜","Record date")}
        <Input type="date" required={snapshot} value={date} onChange={event=>onChange(event.target.value)}
          aria-label={snapshot?t("저장 날짜","Snapshot date"):t("이벤트 날짜","Event date")}/>
      </Field>
      <Button variant="secondary" size="sm" type="submit" disabled={pending}>
        {pending?t("조회 중…","Loading…"):t("날짜 조회","View date")}
      </Button>
      {latestHref&&<Link className={styles.latest} prefetch={false} href={latestHref}>{t("최신 저장일 조회","Latest snapshot")}</Link>}
    </Form>
  </>;
}
