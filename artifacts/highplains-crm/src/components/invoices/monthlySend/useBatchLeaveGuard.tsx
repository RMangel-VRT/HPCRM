import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "wouter";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { guardLinkClick, unsavedGuard } from "@/lib/unsavedGuard";

/** While a push/send batch runs: warn on unload, in-app links, the sidebar and history moves. */
export function useBatchLeaveGuard(running: boolean) {
  const { t } = useTranslation();
  const [, navigate] = useLocation();
  const [pending, setPending] = useState<{ href: string; pop: boolean } | null>(null);
  const runningRef = useRef(running); runningRef.current = running;

  useEffect(() => {
    unsavedGuard.setDirty(running, { protectHistory: true });
    if (!running) setPending(null);
  }, [running]);
  useEffect(() => () => unsavedGuard.setDirty(false), []);
  useEffect(() => {
    document.addEventListener("click", guardLinkClick as never, true);
    const onUnload = (e: BeforeUnloadEvent) => { if (!runningRef.current) return; e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", onUnload);
    return () => { document.removeEventListener("click", guardLinkClick as never, true); window.removeEventListener("beforeunload", onUnload); };
  }, []);
  const guardPending = useSyncExternalStore(unsavedGuard.subscribe, unsavedGuard.getPending, () => null);
  useEffect(() => { if (guardPending) setPending({ href: guardPending, pop: unsavedGuard.isHistoryPending() }); }, [guardPending]);

  const stay = () => { unsavedGuard.clearPending(); setPending(null); };
  const leave = () => {
    const to = pending;
    unsavedGuard.setDirty(false); unsavedGuard.clearPending(); runningRef.current = false; setPending(null);
    if (to) navigate(to.href, to.pop ? { replace: true } : undefined);
  };

  return (
    <AlertDialog open={!!pending} onOpenChange={(o) => { if (!o) stay(); }}>
      <AlertDialogContent data-testid="dialog-batch-leave">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("invoiceCenter.monthly.review.leaveTitle")}</AlertDialogTitle>
          <AlertDialogDescription>{t("invoiceCenter.monthly.review.leaveBody")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={stay} data-testid="button-batch-stay">{t("invoiceCenter.monthly.review.stay")}</AlertDialogCancel>
          <AlertDialogAction onClick={leave} className="bg-destructive text-destructive-foreground hover:bg-destructive/90" data-testid="button-batch-leave">
            {t("invoiceCenter.monthly.review.leave")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
