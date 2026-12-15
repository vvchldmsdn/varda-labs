"use client";

import { Button } from "@/components/cairn-ui";

import { useEffect, useRef, type ReactNode } from "react";
import { Moon, Sun } from "lucide-react";
import Link from "next/link";
import { useHomeTheme, useReducedEffects } from "./use-home-theme";
import styles from "./welcome.module.css";

export function Welcome({step,children}: {step:"portfolio"|"account"|"holding";children:ReactNode}) {
  const {dark,toggle}=useHomeTheme();
  const [reduced]=useReducedEffects();
  const heading = useRef<HTMLHeadingElement>(null);
  const stones = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    heading.current?.focus({preventScroll:true});
    const el=stones.current;
    function stop(){el?.getAnimations({subtree:true}).forEach(a=>a.cancel());}
    const events=new AbortController();
    for(const name of ["pagehide","resize","visibilitychange","popstate"])
      window.addEventListener(name,stop,{signal:events.signal});
    return ()=>{events.abort();stop();};
  },[step]);
  return <main className={styles.welcome} data-cairn-mobile-form data-home-theme={dark?"dark":"light"} data-reduced={reduced}>
    <header><span>cairn labs</span>
      <Button variant="bare" type="button" onClick={toggle} aria-label={dark?"라이트 모드로 전환":"다크 모드로 전환"}>{dark?<Sun size={18}/>:<Moon size={18}/>}</Button>
    </header>
    <section key={step}>
      <div className={styles.stones} ref={stones} aria-hidden="true"><i/><i/><i/></div>
      <h1 tabIndex={-1} ref={heading}>{step==="portfolio"?"반가워요":step==="account"?"첫 계좌를 만들어 볼까요?":"보유한 종목부터 시작해요"}</h1>
      <p>{step==="portfolio"?"지금 가진 자산을 담고, 나만의 투자 기록을 쌓아 보세요.":step==="account"?"계좌번호나 금융기관 비밀번호는 필요 없어요.":"잔고 사진이나 직접 입력으로 시작할 수 있어요. 매입가는 나중에 추가해도 돼요."}</p>
      {children}
      <Link href="/portfolio/onboarding?step=quick">간편 포트폴리오로 시작</Link>
    </section>
  </main>;
}
