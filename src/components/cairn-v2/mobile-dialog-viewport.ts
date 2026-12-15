import { V38_MOBILE_QUERY } from "./use-v38-mobile";

// The on-screen keyboard can shrink the visual viewport without changing 100dvh.
export function followDialogViewport(dialog: HTMLDialogElement) {
  const viewport = window.visualViewport;
  const mobile = matchMedia(V38_MOBILE_QUERY);
  const update = () => {
    if (!mobile.matches || !viewport || viewport.scale !== 1) {
      dialog.style.removeProperty("--visible-top");
      dialog.style.removeProperty("--visible-height");
      return;
    }
    dialog.style.setProperty("--visible-top", viewport.offsetTop + "px");
    dialog.style.setProperty("--visible-height", viewport.height + "px");
  };
  update();
  mobile.addEventListener("change", update);
  viewport?.addEventListener("resize", update);
  viewport?.addEventListener("scroll", update);
  return () => {
    mobile.removeEventListener("change", update);
    viewport?.removeEventListener("resize", update);
    viewport?.removeEventListener("scroll", update);
  };
}
