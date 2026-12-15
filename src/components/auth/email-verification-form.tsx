"use client";

import Link from "next/link";
import { useEffect, useId, useState, type FormEvent } from "react";
import { ArrowRight, Check, LoaderCircle, MailCheck } from "lucide-react";
import { authClient } from "@/lib/auth/auth-client";
import { authErrorMessage } from "@/lib/auth/auth-error-message";
import { AUTH_EMAIL_VERIFIED_PATH } from "@/lib/auth/auth-methods";
import { AuthElement, AuthText } from "./auth-localized";
import { T } from "@/components/i18n/localized-text";
import styles from "./auth-experience.module.css";
import { Button as CairnButton, Field as CairnField, Fieldset as CairnFieldset, InfoDisclosure, Status as CairnStatus } from "@/components/cairn-ui";


export function EmailVerificationForm({
  initialEmail = "",
  initialCooldownSeconds = 0,
  enabled,
  preview = false,
  onBack,
}: {
  initialEmail?: string;
  initialCooldownSeconds?: number;
  enabled: boolean;
  preview?: boolean;
  onBack?: () => void;
}) {
  const id = useId();
  const [email, setEmail] = useState(initialEmail);
  const [step, setStep] = useState<"email" | "code" | "complete">(
    initialEmail ? "code" : "email",
  );
  const [otp, setOtp] = useState("");
  const [pending, setPending] = useState<"send" | "verify" | null>(null);
  const [seconds, setSeconds] = useState(initialCooldownSeconds);
  const [error, setError] = useState("");
  const [requested, setRequested] = useState(false);
  const unavailable = !enabled && !preview;
  const signInHref = `/auth/sign-in${preview ? "?preview=design" : "?verified=1"}`;

  useEffect(() => {
    if (seconds <= 0) return;
    const timer = window.setTimeout(() => setSeconds(seconds - 1), 1_000);
    return () => window.clearTimeout(timer);
  }, [seconds]);

  async function sendCode() {
    if (pending || seconds > 0 || unavailable) return;
    setPending("send");
    setError("");
    setRequested(false);
    try {
      if (!preview) {
        const result = await authClient.sendVerificationEmail({
          email: email.trim(),
          callbackURL: AUTH_EMAIL_VERIFIED_PATH,
        });
        if (result.error) {
          setError(authErrorMessage(result.error));
          return;
        }
      }
      setEmail(email.trim());
      setOtp("");
      setStep("code");
      setSeconds(60);
      setRequested(true);
    } catch {
      setError(authErrorMessage(null));
    } finally {
      setPending(null);
    }
  }

  async function verifyCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || unavailable || !/^[0-9]{6}$/.test(otp)) return;
    setPending("verify");
    setError("");
    setRequested(false);
    const submittedCode = otp;
    setOtp("");
    try {
      if (!preview) {
        const result = await authClient.emailOtp.verifyEmail({ email, otp: submittedCode });
        if (result.error) {
          setError(authErrorMessage(result.error));
          return;
        }
        if (result.data?.status !== true || result.data.user?.emailVerified !== true) {
          setError("인증 결과를 확인하지 못했습니다. 로그인 화면에서 다시 확인해 주세요.");
          return;
        }
      }
      setStep("complete");
    } catch {
      setError(authErrorMessage(null));
    } finally {
      setPending(null);
    }
  }

  function changeEmail() {
    if (pending) return;
    setOtp("");
    setError("");
    setRequested(false);
    if (onBack) onBack();
    else setStep("email");
  }

  if (step === "complete") return (
    <div className={styles.stack}>
      <CairnStatus as="p" tone="neutral" className={styles.verificationState} role="status">
        <Check size={22} aria-hidden="true" />
        <AuthText>{preview ? "인증 완료 화면 미리보기" : "이메일 인증을 완료했습니다."}</AuthText>
      </CairnStatus>
      <p className={styles.note}><AuthText>{preview
        ? "화면 미리보기입니다. 메일 전송과 실제 인증은 수행하지 않습니다."
        : "가입할 때 설정한 비밀번호로 로그인해 주세요."}</AuthText></p>
      <Link href={signInHref} className={styles.primaryButton}>
        <AuthText>{"로그인으로 계속"}</AuthText><ArrowRight size={16} aria-hidden="true" />
      </Link>
    </div>
  );

  return (
    <div className={styles.stack}>
      <AuthElement as="form"
        className={styles.emailForm}
        aria-label={step === "email" ? "인증 코드 요청" : "인증 코드 확인"}
        onSubmit={step === "code" ? verifyCode : (event) => {
          event.preventDefault();
          const action = (event.nativeEvent as SubmitEvent).submitter;
          if (action instanceof HTMLButtonElement && action.value === "existing") {
            setEmail(email.trim());
            setStep("code");
            setError("");
          } else void sendCode();
        }}
      >
        <CairnFieldset className={styles.form} disabled={!!pending || unavailable}>
          {step === "email" ? (
            <div className={styles.field}>
              <CairnField htmlFor={`${id}-email`}><AuthText>{"이메일"}</AuthText></CairnField>
              <AuthElement as="input" id={`${id}-email`} type="email" name="email"
                value={email} onChange={(event) => setEmail(event.target.value)}
                autoComplete="email" inputMode="email" autoCapitalize="none"
                spellCheck={false} maxLength={254} required className={styles.input}
                placeholder="name@example.com" />
            </div>
          ) : (
            <>
              <div className={styles.verificationState}>
                <MailCheck size={22} aria-hidden="true" />
                <strong><T ko="메일의 6자리 코드를 입력해 주세요" en="Enter the 6-digit code in your email" /></strong>
              </div>
              <p className={styles.note} id={`${id}-hint`}>
                <span className={styles.emailAddress}>{email}</span>
              </p>
              <div className={styles.field}>
                <CairnField htmlFor={`${id}-otp`}><AuthText>{"인증 코드"}</AuthText></CairnField>
                <AuthElement as="input" id={`${id}-otp`} name="otp" type="text"
                  value={otp} onChange={(event) => setOtp(event.target.value.replace(/\s/g, ""))}
                  onPaste={(event) => {
                    const pastedCode = event.clipboardData.getData("text").replace(/\s/g, "");
                    if (/^[0-9]{6}$/.test(pastedCode)) {
                      event.preventDefault();
                      setOtp(pastedCode);
                    }
                  }}
                  inputMode="numeric" autoComplete="one-time-code" autoCapitalize="none"
                  spellCheck={false} pattern="[0-9]{6}" minLength={6} maxLength={6}
                  required autoFocus aria-describedby={`${id}-hint`}
                  aria-invalid={error ? true : undefined}
                  className={`${styles.input} ${styles.verificationCode}`} placeholder="6자리 숫자" />
              </div>
            </>
          )}
          {error ? <CairnStatus as="p" tone="danger" className={styles.error} role="alert"><AuthText>{error}</AuthText></CairnStatus> : null}
          {requested && <CairnStatus as="p" tone="neutral" className={styles.notice} role="status">
            {preview ? <AuthText>{"화면 미리보기입니다. 메일 전송과 실제 인증은 수행하지 않습니다."}</AuthText>
              : <T ko="코드를 요청했어요. 이 이메일로 가입한 미인증 계정이 있으면 메일이 발송돼요." en="Code requested. An email will be sent if this address has an unverified account." />}
          </CairnStatus>}
          <CairnButton variant="primary" type="submit" className={styles.primaryButton} aria-busy={!!pending}
            disabled={step === "email" ? seconds > 0 : !/^[0-9]{6}$/.test(otp)}>
            <AuthText>{pending === "verify" ? "확인 중" : pending === "send" ? "요청 중" : step === "code" ? "인증하고 계속" : "인증 코드 요청"}</AuthText>
            {pending ? <LoaderCircle size={17} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <ArrowRight size={17} aria-hidden="true" />}
          </CairnButton>
          {step === "email" ? <CairnButton variant="ghost" type="submit" value="existing" className={styles.textLink}>
            <AuthText>{"이미 받은 코드 입력"}</AuthText>
          </CairnButton> : null}
        </CairnFieldset>
      </AuthElement>
      {unavailable ? <p className={styles.note}><AuthText>{"이메일 인증은 준비 중입니다."}</AuthText></p> : null}
      {step === "code" && !preview && !unavailable && <InfoDisclosure summary={<T ko="코드를 받지 못했나요?" en="Didn't get a code?" />}>
        <T ko="이메일 주소와 스팸함을 확인해 주세요. 코드가 만료되면 다시 요청할 수 있어요." en="Check your address and spam folder. Request a new code if the previous one expired." />
      </InfoDisclosure>}
      {step === "code" ? (
        <>
          <CairnButton variant="secondary" type="button" className={styles.secondaryButton} onClick={sendCode}
            disabled={!!pending || seconds > 0 || unavailable}>
            <AuthText>{pending === "send" ? "요청 중" : seconds > 0 ? `${seconds}초 후 재전송` : "인증 코드 재전송"}</AuthText>
          </CairnButton>
          <CairnButton variant="secondary" type="button" className={styles.textLink} onClick={changeEmail} disabled={!!pending}>
            <AuthText>{"다른 이메일 사용"}</AuthText>
          </CairnButton>
        </>
      ) : seconds > 0 ? <CairnStatus as="p" tone="neutral" className={styles.note} role="status"><AuthText>{`${seconds}초 후 재전송`}</AuthText></CairnStatus> : null}
      <Link href={`/auth/sign-in${preview ? "?preview=design" : ""}`} className={styles.textLink}>
        <AuthText>{"로그인으로 돌아가기"}</AuthText>
      </Link>
    </div>
  );
}
