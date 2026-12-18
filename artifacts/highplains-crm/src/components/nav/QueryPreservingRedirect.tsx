import { Redirect, useLocation, useRouter } from "wouter";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { joinPathSearch, settingsKeyForPath, withSettingsParam } from "@/components/settings/settingsUrl";
import { PLANT_LIBRARY_PATH } from "./estimatesRail";

/** Keep deep-link filters when retiring a navigation entry or route alias. */
export function QueryPreservingRedirect({ to }: { to: string }) {
  const router = useRouter();
  // useSearch() decodes the string, which can corrupt encoded delimiters.
  const search = router.searchHook(router).replace(/^\?/, "");
  return <Redirect to={search ? `${to}?${search}` : to} />;
}

export function OperationsRedirect() {
  return <QueryPreservingRedirect to="/dashboard/campaigns" />;
}

/** Invoicing's retired "Projects in progress" page duplicated the Project Center's Needs Billing view. */
export const PROJECTS_NEEDS_BILLING_PATH = "/dashboard/projects?view=needs_billing";
export function ProjectsInProgressRedirect() {
  return <Redirect to={PROJECTS_NEEDS_BILLING_PATH} />;
}

/**
 * Retired settings URLs (/dashboard/settings[/<key or alias>], /dashboard/seasons)
 * open the Settings modal over the Dashboard, keeping every other query parameter.
 * Routes keep their role gates; the modal then applies the page's own open check.
 */
export function SettingsRedirect() {
  const { user } = useAuth();
  const [path] = useLocation();
  const router = useRouter();
  const search = router.searchHook(router).replace(/^\?/, "");
  const key = settingsKeyForPath(user, path);
  return <Redirect to={joinPathSearch("/dashboard", withSettingsParam(search, key ?? null))} replace />;
}

export function SeasonsRedirect() {
  return <SettingsRedirect />;
}

/** One notice per bookmark navigation, including React StrictMode effect replay. */
export function PlantPaletteRedirect() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const notified = useRef(false);
  useEffect(() => {
    if (notified.current) return;
    notified.current = true;
    toast({ description: t("paletteRetirement.redirectNotice") });
  }, [t, toast]);
  return <QueryPreservingRedirect to={PLANT_LIBRARY_PATH} />;
}
