"use client";

import { CairnMark } from "@/components/brand-logo";
import { Button, PageTitle } from "@/components/cairn-ui";
import styles from "./route-feedback.module.css";

export default function GlobalError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  return (
    <html lang="ko" className={styles.systemDocument}>
      <body>
        <main className={`${styles.recovery} ${styles.systemRecovery}`}>
          <section className={styles.recoveryContent} aria-labelledby="global-error-title">
            <CairnMark className={styles.mark} />
            <PageTitle id="global-error-title">서비스 화면을 불러오지 못했어요</PageTitle>
            <p>잠시 후 다시 시도해 주세요.</p>
            {error.digest && (
              <p className={styles.reference}>
                확인 코드 <code>{error.digest}</code>
              </p>
            )}
            <div className={styles.actions}>
              <Button variant="primary" type="button" onClick={() => retry()}>
                다시 시도
              </Button>
            </div>
          </section>
        </main>
      </body>
    </html>
  );
}
