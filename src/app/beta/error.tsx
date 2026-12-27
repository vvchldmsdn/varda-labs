"use client";

import {useTransition} from "react";
import {Button, Status} from "@/components/cairn-ui";
import {T} from "@/components/i18n/localized-text";
import {PendingNavigation} from "@/components/cairn-v2/authorized-navigation";

export default function BetaError({unstable_retry:retry}:{unstable_retry:()=>void}) {
  const [pending, start] = useTransition();
  return <PendingNavigation>
    <section className="mx-auto max-w-md px-4 py-10 text-center" aria-busy={pending}>
      <Status as="p" role="alert"><T ko="화면을 불러오지 못했어요." en="Couldn't load this screen." /></Status>
      <Button type="button" variant="secondary" disabled={pending} onClick={()=>start(retry)}>
        {pending ? <T ko="다시 불러오는 중" en="Retrying" /> : <T ko="다시 시도" en="Try again" />}
      </Button>
    </section>
  </PendingNavigation>;
}
