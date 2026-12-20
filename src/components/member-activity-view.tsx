import Link from "next/link";
import { ACTIVITY_FEATURES, type ActivityFeature } from "@/lib/member-activity";
import type { MemberActivityReport } from "@/db/queries/member-activity";
import styles from "./member-activity.module.css";
import { FactList, InfoDisclosure, PageTitle as CairnPageTitle, SectionTitle as CairnSectionTitle } from "@/components/cairn-ui";

const integer = new Intl.NumberFormat("ko-KR");
const date = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
export function MemberActivityView({ report, children }: { report: MemberActivityReport; children?: React.ReactNode }) {
  return <main className={styles.page}>
    <nav className={styles.nav}><Link href="/">CAIRN LABS</Link><Link href="/auth/session?view=account">내 계정</Link></nav>
    <header className={styles.header}><div><p className={styles.eyebrow}>MEMBERS · 관리자</p><CairnPageTitle>회원 활동</CairnPageTitle><p>최근 90일 · 한국시간</p></div><Link className={styles.refresh} href="/management/members">새로 확인 ↻</Link></header>
    <div className={styles.stats}>{[["연결된 회원",report.total],["24시간 내 활동",report.recent],["재방문 · 2회 이상",report.returning]].map(([label,value]) => <div key={label}><span>{label}</span><strong>{integer.format(Number(value))}<small>명</small></strong></div>)}</div>
    {children}
    <InfoDisclosure className={styles.explanation} summary="집계 기준">
      <FactList rows={[
        {label:"활동 기록",value:"로그인한 회원이 기능 화면을 열거나 돌아온 시점"},
        {label:"방문",value:"마지막 활동 후 30분 이상 지나면 새 방문"},
        {label:"재방문",value:"최근 90일 동안 2회 이상 방문"},
        {label:"기능 이용",value:"같은 기능의 1분 이내 반복은 1회로 집계"},
        {label:"최근 접속",value:"마지막으로 수집된 활동 시각"},
        {label:"집계된 회원",value:`${integer.format(report.observed)}명 / 전체 ${integer.format(report.total)}명`},
      ]}/>
      <p>최근 90일의 방문·활동일·기능 이용을 집계하며 이전 기록을 소급하지 않습니다. 화면을 조회해도 기능 실행이나 계산 완료 여부는 알 수 없습니다.</p>
      <p>포트폴리오가 연결된 활성 계정만 집계합니다. 가입 후 입력을 시작하지 않은 계정과 익명 방문, 샘플 체험, 인증 화면은 제외합니다. 기록이 없는 회원의 신원 정보는 다음 로그인 활동 후 표시됩니다.</p>
    </InfoDisclosure>
    <div className={styles.heading}><CairnSectionTitle>회원별 기록</CairnSectionTitle><span>30분 이상 활동이 없으면 새 방문</span></div>
    <div className={styles.list}>{report.rows.length ? report.rows.map(row => <article key={row.id} className={styles.row}>
      <div className={styles.identity}><strong>{row.name || row.email || `회원 ${row.id.slice(0,8)}`}</strong>{row.email && row.name ? <span>{row.email}</span> : null}<small>{row.visits > 1 ? "재방문" : row.visits === 1 ? "첫 방문" : "최근 기록 없음"}</small></div>
      <div><span className={styles.label}>최근 접속</span><time dateTime={row.lastSeen ?? undefined}>{row.lastSeen ? date.format(new Date(row.lastSeen)) : "아직 집계 전"}</time></div>
      <div><span className={styles.label}>방문 / 활동일</span><strong>{integer.format(row.visits)}회 <span className={styles.muted}>/ {integer.format(row.activeDays)}일</span></strong></div>
      <details className={styles.features}><summary>사용 기능 <span>{row.features.length}</span></summary>{row.features.length ? <ul>{row.features.map(item => <li key={item.feature}><span>{ACTIVITY_FEATURES[item.feature as ActivityFeature] ?? "기타"}</span><strong>{integer.format(item.views)}회</strong></li>)}</ul> : <p>새 활동이 생기면 표시됩니다.</p>}</details>
    </article>) : <p className={styles.empty}>아직 표시할 회원이 없습니다.</p>}</div>
    <nav aria-label="회원 목록 페이지" className={styles.pagination}>{report.page > 1 ? <Link href={`/management/members?page=${report.page-1}`}>← 이전</Link> : <span />}<span>{report.page}</span>{report.page*50 < report.total ? <Link href={`/management/members?page=${report.page+1}`}>다음 →</Link> : <span />}</nav>
  </main>;
}
