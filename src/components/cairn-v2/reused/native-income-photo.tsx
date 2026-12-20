"use client";

import { useState } from "react";
import { PhotoIntake, PhotoEvidence, useLocalPhotos } from "@/components/trade-import/photo-intake";
import { Button, InfoDisclosure, Status } from "@/components/cairn-ui";
import { incomePhotoCandidate } from "@/lib/native-income-photo";

export function IncomePhoto({paymentDate, disabled, apply, t}: {
  paymentDate:()=>string; disabled:boolean; apply:(values:Record<string,string>)=>void; t:(ko:string,en:string)=>string;
}) {
  const source = useLocalPhotos(disabled, true);
  const [review,setReview] = useState<{id:string;values:Record<string,string>} | null>(null);
  const [issue,setIssue] = useState<string | null>(null);
  const image = source.photos.find(row=>row.id===review?.id);
  return <InfoDisclosure summary={t("지급 사진에서 입력", "Read a payment photo")}>
    <PhotoIntake source={source} disabled={disabled} onRead={pages=>{
      const values = source.photos.length === 1 && pages.length === 1 && incomePhotoCandidate(pages[0].text, paymentDate());
      setIssue(values ? null : pages[0]?.id ?? null);
      setReview(values ? {id:pages[0].id,values} : null);
      return values ? [pages[0].id] : [];
    }} />
    {source.photos.some(photo=>photo.id===issue) ?
      <Status tone="warning">{t("지급일과 세후 수령액이 보이는 사진 한 장을 선택하거나 직접 입력해 주세요.", "Choose one photo showing the date and net payment, or enter manually.")}</Status>
      : image && review && <>
        <PhotoEvidence photo={image}/>
        <strong>{review.values.paidOn} · {review.values.amount} {review.values.currency}</strong>
        <Button type="button" variant="secondary" disabled={disabled || !!source.progress} onClick={()=>{
          apply(review.values); source.clear(); setReview(null);
        }}>{t("사진 확인 후 입력값 교체","Review photo and replace fields")}</Button>
      </>}
  </InfoDisclosure>;
}
