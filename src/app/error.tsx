"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { RotateCcw } from "lucide-react";
import { useEffect } from "react";
import { CairnMark } from "@/components/brand-logo";
import { useHomeTheme } from "@/components/cairn-v2/use-home-theme";
import { T } from "@/components/i18n/localized-text";
import { Button, PageTitle } from "@/components/cairn-ui";
import styles from "./route-feedback.module.css";

export default function AppError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  const path = usePathname();
  const { dark } = useHomeTheme();
  const beta = path === "/beta" || path?.startsWith("/beta/");
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main className={styles.recovery} data-recovery-theme={beta && dark ? "dark" : undefined}>
      <section className={styles.recoveryContent} aria-labelledby="app-error-title">
        <CairnMark className={styles.mark} />
        <PageTitle id="app-error-title">
          <T ko="화면을 불러오지 못했어요" en="This view could not be loaded" />
        </PageTitle>
        <p>
          {error.digest
            ? <T ko="문제가 반복되면 아래 확인 코드를 알려 주세요." en="If the problem persists, share the reference code below." />
            : <T ko="잠시 후 다시 시도해 주세요." en="Please try again shortly." />}
        </p>
        {error.digest && (
          <p className={styles.reference}>
            <T ko="확인 코드" en="Reference code" /> <code>{error.digest}</code>
          </p>
        )}
        <div className={styles.actions}>
          <Button variant="primary" type="button" onClick={() => retry()}>
            <RotateCcw size={16} aria-hidden="true" /> <T ko="다시 시도" en="Try again" />
          </Button>
          <Link className={styles.homeLink} href="/">
            <T ko="홈으로" en="Go home" />
          </Link>
        </div>
      </section>
    </main>
  );
}
