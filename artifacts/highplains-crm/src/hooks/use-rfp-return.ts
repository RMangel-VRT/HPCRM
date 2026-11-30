import { useEffect } from "react";

const OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]';
const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

/** Observe overlays before children dismiss them; never consume their Escape event. */
export function useRfpReturn(enabled: boolean, navigate: (path: string) => void) {
  useEffect(() => {
    if (!enabled) return;
    const blocked = new WeakSet<Event>();
    const capture = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.querySelector(OVERLAY) ||
          (event.target instanceof Element && event.target.closest(EDITABLE)) ||
          document.activeElement?.closest(EDITABLE)) blocked.add(event);
    };
    const bubble = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.repeat || blocked.has(event)) return;
      event.preventDefault();
      navigate("/dashboard/bids");
    };
    document.addEventListener("keydown", capture, true);
    window.addEventListener("keydown", bubble);
    return () => {
      document.removeEventListener("keydown", capture, true);
      window.removeEventListener("keydown", bubble);
    };
  }, [enabled, navigate]);
}
