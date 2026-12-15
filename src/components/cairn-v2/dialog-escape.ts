import type { KeyboardEvent } from "react";

// Repeated native Escape requests can become non-cancelable. Handle the key
// before the browser closes the dialog so nested steps keep their scroll lock.
export function handleDialogEscape(event: KeyboardEvent<HTMLDialogElement>, back: () => void) {
  if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing ||
      (event.target as Element).closest("dialog") !== event.currentTarget) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) back();
}
