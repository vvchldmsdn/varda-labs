import { T } from "@/components/i18n/localized-text";
import { localizedMetadata } from "@/lib/i18n/server";
import { AuthEntry } from "@/components/auth/auth-entry";

export const dynamic = "force-dynamic";
export async function generateMetadata() {
  return localizedMetadata({
  title: "로그인 | CAIRN LABS",
  robots: { index: false, follow: false },
}, "Sign in | CAIRN LABS");
}

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ cleanup?: string; preview?: string; verified?: string; error?: string; returnTo?: string | string[] }>;
}) {
  const params = await searchParams;
  return <>
    {params.cleanup === "pending" && <p role="alert"><T ko="로그아웃했지만 기기의 임시 기록을 모두 지우지 못했어요. 브라우저의 사이트 저장 데이터를 확인해 주세요." en="Signed out, but some drafts could not be cleared. Check this site’s storage in your browser." /></p>}
    <AuthEntry mode="sign-in" preview={params.preview === "design"} verified={params.verified === "1" && !params.error} callbackError={Boolean(params.error)} returnTo={params.returnTo} />
  </>;
}
