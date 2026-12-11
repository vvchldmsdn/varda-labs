import { CairnMark } from "@/components/brand-logo";
import { T } from "@/components/i18n/localized-text";
import { SecondaryPageHeader } from "@/components/secondary-page-header";
import styles from "./route-feedback.module.css";

export default function AppLoading() {
  return (
    <main className="varda-page varda-stage-page">
      <SecondaryPageHeader />
      <div className="varda-stage-content">
        <section className={`varda-loading ${styles.loading}`}>
          <p className={styles.loadingStatus} role="status">
            <CairnMark />
            <T ko="화면을 준비하고 있어요" en="Preparing your view" />
          </p>
          <div className={styles.loadingLayout} aria-hidden="true">
            <div className={styles.loadingIntro}>
              <div className={styles.loadingTitle} />
              <div className={styles.loadingLine} />
              <div className={styles.loadingLine} />
            </div>
            <div className={styles.loadingRows}>
              <span />
              <span />
              <span />
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
