import { Suspense, useCallback, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useRouter } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { hrefToPath, unsavedGuard } from "@/lib/unsavedGuard";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { SectionRail, type RailSection } from "@/components/nav/SectionRail";
import {
  canEditSettingsPage, defaultSettingsPage, resolveSettingsKey, settingsPagesFor, type SettingsViewer,
} from "../../../../../lib/db/src/settingsPages";
import { SETTINGS_PAGE_VIEWS } from "./settingsPageViews";
import { SettingsPageHeader } from "./SettingsPageHeader";
import { joinPathSearch, settingsHref, settingsKeyForPath, settingsParam, withSettingsParam } from "./settingsUrl";

/* Element that opened the modal; focus returns to it on close (the modal has no DialogTrigger). */
let opener: HTMLElement | null = null;
function rememberOpener(el: Element | null | undefined) {
  opener = el instanceof HTMLElement && el !== document.body ? el : null;
}

/** Current location as the router sees it: path (without base) and the raw, undecoded search. */
function useRawLocation() {
  const [path, navigate] = useLocation();
  const router = useRouter();
  // useSearch() decodes the string, which can corrupt encoded delimiters.
  const search = router.searchHook(router).replace(/^\?/, "");
  return { path, search, navigate };
}

/** Open the Settings modal over the current page (on the viewer's default page when no key is given). */
export function useOpenSettings() {
  return useOpenSettingsFor(useAuth().user);
}

/** Same as useOpenSettings, for components that receive the viewer as props instead of reading auth. */
export function useOpenSettingsFor(user: SettingsViewer) {
  const { path, search, navigate } = useRawLocation();
  return useCallback((key?: string | null, openerEl?: Element | null) => {
    const target = key ? resolveSettingsKey(user, key) : defaultSettingsPage(user);
    if (!target) return;
    const alreadyOpen = settingsParam(search) !== null;
    if (!alreadyOpen) rememberOpener(openerEl ?? document.activeElement);
    navigate(joinPathSearch(path, withSettingsParam(search, target)), alreadyOpen ? { replace: true } : undefined);
  }, [user, path, search, navigate]);
}

/**
 * The Settings window. Mounted once in the authenticated shell; the open page
 * lives in the URL as ?settings=<key> on top of whatever page is underneath.
 */
export default function SettingsModal() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { path, search, navigate } = useRawLocation();
  const requested = settingsParam(search);
  const resolved = requested === null ? null : resolveSettingsKey(user, requested);
  const openKey = requested !== null && resolved === requested ? requested : null;

  // Bad or forbidden keys fall back to the viewer's default page, or close when there is none.
  useEffect(() => {
    if (requested === null || resolved === requested) return;
    navigate(joinPathSearch(path, withSettingsParam(search, resolved)), { replace: true });
  }, [requested, resolved, path, search, navigate]);

  // Keep the last page rendered while the close animation runs.
  const shownKey = useRef<string | null>(null);
  if (openKey) shownKey.current = openKey;

  const latest = useRef({ user, path, search, openKey, navigate });
  latest.current = { user, path, search, openKey, navigate };

  /** Open, switch (key) or close (null). Switching and closing respect unsaved edits. */
  const go = useCallback((key: string | null) => {
    const { path: p, search: s, openKey: current, navigate: nav } = latest.current;
    if (key === current) return;
    const target = joinPathSearch(p, withSettingsParam(s, key));
    if (!current) { nav(target); return; }
    if (unsavedGuard.isDirty()) { unsavedGuard.requestLeave(target); return; }
    nav(target, { replace: true });
  }, []);

  // Window capture runs before every document-level page guard, so links to
  // settings URLs open or switch the modal instead of leaving the page.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.hasAttribute("download")) return;
      if ((anchor.getAttribute("target") || "_self") !== "_self") return;
      let url: URL;
      try { url = new URL(anchor.getAttribute("href")!, window.location.href); } catch { return; }
      if (url.origin !== window.location.origin) return;
      const key = settingsKeyForPath(latest.current.user, hrefToPath(url.pathname));
      // Not a settings URL, or nothing this viewer may open: the route gates decide.
      if (!key) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!latest.current.openKey) rememberOpener(anchor);
      go(key);
    };
    window.addEventListener("click", onClick, true);
    return () => window.removeEventListener("click", onClick, true);
  }, [go]);

  const sections: RailSection[] = useMemo(() => settingsPagesFor(user).map(group => ({
    label: t(group.labelKey),
    items: group.pages.map(page => ({
      key: page.key, label: t(page.labelKey), href: settingsHref(page.key), icon: SETTINGS_PAGE_VIEWS[page.key]?.icon,
      lockedLabel: canEditSettingsPage(user, page.key) ? undefined : t("settings.viewOnly.locked"),
    })),
  })), [user, t]);

  const key = openKey ?? shownKey.current;
  const view = key ? SETTINGS_PAGE_VIEWS[key] : undefined;
  const readOnly = key ? !canEditSettingsPage(user, key) : true;

  return (
    <Dialog open={!!openKey} onOpenChange={open => { if (!open) go(null); }}>
      <DialogContent
        aria-describedby={undefined}
        closeLabel={t("settings.modal.close")}
        data-testid="settings-modal"
        className="flex h-[min(860px,calc(100dvh-48px))] w-[min(1240px,calc(100vw-48px))] max-w-none flex-col gap-0 overflow-hidden p-0 md:flex-row sm:rounded-xl"
        onCloseAutoFocus={e => {
          // Radix also runs this, deferred, when an open modal unmounts (sign-out); only a real close may use the opener.
          if (latest.current.openKey) return;
          e.preventDefault();
          const el = opener;
          opener = null;
          if (el?.isConnected) el.focus();
        }}
      >
        <DialogTitle className="sr-only">{t("settings.title")}</DialogTitle>
        {/* On narrow screens the pill row leaves room for the close button. */}
        <div className="min-w-0 shrink-0 border-b border-rail-border bg-rail pr-11 [&>nav]:border-b-0 md:flex md:border-b-0 md:bg-transparent md:pr-0">
          <SectionRail title={t("settings.title")} ariaLabel={t("settings.rail.ariaLabel")} sections={sections} activeKey={key ?? ""} />
        </div>
        <div className="relative min-h-0 min-w-0 flex-1 overflow-y-auto p-6 md:p-8 md:pr-14" data-testid="settings-modal-content">
          <Suspense fallback={<p className="text-sm text-muted-foreground" data-testid="settings-modal-loading">{t("common.loading")}</p>}>
            {key && view && <>
              <SettingsPageHeader pageKey={key} readOnly={readOnly} />
              {view.render(key, readOnly)}
            </>}
          </Suspense>
        </div>
      </DialogContent>
    </Dialog>
  );
}
