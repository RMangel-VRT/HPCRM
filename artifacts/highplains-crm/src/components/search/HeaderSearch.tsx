import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { useTranslation } from "react-i18next";
import { Search } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { useIsMobile } from "@/hooks/use-mobile";
import { unsavedGuard } from "@/lib/unsavedGuard";
import { OPEN_SEARCH_EVENT, searchShortcutLabel } from "@/lib/openSearch";
import { cn } from "@/lib/utils";
import SearchWindow from "./SearchWindow";

/** A dialog or the Settings window that isn't ours. Popovers and menus don't count. */
const otherDialogOpen = () => [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')]
  .some(el => !el.closest("[data-radix-popper-content-wrapper]") && el.getAttribute("data-state") !== "closed");

function Entry() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [location, navigate] = useLocation();
  const isMobile = useIsMobile();
  const openRef = useRef(open);
  openRef.current = open;
  const opener = useRef<HTMLElement | null>(null);
  const leaving = useRef(false);

  const show = useCallback(() => {
    if (openRef.current) return;
    opener.current = document.activeElement as HTMLElement | null;
    leaving.current = false;
    setOpen(true);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "k") return;
      if (!openRef.current && otherDialogOpen()) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (openRef.current) setOpen(false); else show();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener(OPEN_SEARCH_EVENT, show);
    return () => { window.removeEventListener("keydown", onKey, true); window.removeEventListener(OPEN_SEARCH_EVENT, show); };
  }, [show]);
  useEffect(() => { setOpen(false); }, [location]);

  const go = (href: string) => {
    leaving.current = true;
    setOpen(false);
    if (unsavedGuard.isDirty()) unsavedGuard.requestLeave(href);
    else navigate(href);
  };

  return (
    <div className="shrink-0">
      <button type="button" onClick={show} data-testid="button-header-search"
        className="header-search-wide h-10 items-center gap-2 rounded-md border bg-muted/40 px-3 text-sm text-muted-foreground hover-elevate">
        <Search aria-hidden="true" className="h-4 w-4 shrink-0" />
        <span className="flex-1 truncate text-left">{t("headerBar.search.trigger")}</span>
        <kbd className="shrink-0 rounded border bg-background px-1.5 py-0.5 font-mono text-[0.68rem]">{searchShortcutLabel()}</kbd>
      </button>
      <Button variant="ghost" size="icon" onClick={show} aria-label={t("headerBar.search.title")}
        className="header-search-narrow" data-testid="button-header-search-icon">
        <Search aria-hidden="true" className="h-5 w-5" />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent data-testid="dialog-search"
          className={cn("flex flex-col gap-0 overflow-hidden p-0 [&>button]:hidden", isMobile
            ? "!left-0 !top-0 h-[100dvh] w-screen max-w-none !translate-x-0 !translate-y-0 border-0"
            : "h-[min(600px,85dvh)] w-[calc(100vw-2rem)] max-w-[860px]")}
          onCloseAutoFocus={e => {
            e.preventDefault();
            // Back to where the viewer was, unless they're on their way somewhere else.
            if (!leaving.current && opener.current?.isConnected) opener.current.focus();
          }}>
          <DialogTitle className="sr-only">{t("headerBar.search.title")}</DialogTitle>
          <DialogDescription className="sr-only">{t("headerBar.search.placeholder")}</DialogDescription>
          <SearchWindow go={go} close={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function HeaderSearch() {
  const { user } = useAuth();
  if (!user || user.isSuperAdminBool || !user.activeCompanyId) return null;
  return <Entry key={`${user.activeCompanyId}:${user.id}`} />;
}
