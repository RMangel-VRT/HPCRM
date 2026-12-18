import { defaultSettingsPage, resolveSettingsKey, type SettingsViewer } from "../../../../../lib/db/src/settingsPages";

/** The query parameter that holds the open Settings page on top of any app page. */
export const SETTINGS_PARAM = "settings";

/** In-app link to a Settings page. The Settings modal intercepts these; direct loads redirect. */
export const settingsHref = (key: string) => `/dashboard/settings/${key}`;

function paramName(part: string): string {
  const raw = part.split("=")[0];
  try { return decodeURIComponent(raw.replace(/\+/g, " ")); } catch { return raw; }
}

/** The requested Settings page in a raw search string, or null when the modal is closed. */
export function settingsParam(search: string): string | null {
  return new URLSearchParams(search.replace(/^\?/, "")).get(SETTINGS_PARAM);
}

/**
 * Set (or with null, remove) the settings parameter. Every other parameter is
 * kept byte-for-byte, so encoded delimiters in deep-link filters survive.
 */
export function withSettingsParam(search: string, key: string | null): string {
  const parts = search.replace(/^\?/, "").split("&").filter(part => part && paramName(part) !== SETTINGS_PARAM);
  if (key) parts.push(`${SETTINGS_PARAM}=${encodeURIComponent(key)}`);
  return parts.join("&");
}

export const joinPathSearch = (path: string, search: string) => (search ? `${path}?${search}` : path);

/**
 * The Settings page an in-app path asks for: undefined when the path is not a
 * settings URL, null for bare /dashboard/settings (the viewer's default page).
 */
export function requestedSettingsPage(pathname: string): string | null | undefined {
  if (/^\/dashboard\/seasons\/?$/.test(pathname)) return "seasons";
  const match = pathname.match(/^\/dashboard\/settings(?:\/([^/]+))?\/?$/);
  if (!match) return undefined;
  if (!match[1]) return null;
  try { return decodeURIComponent(match[1]); } catch { return match[1]; }
}

/** The page a settings path opens for this viewer, or null when it opens nothing. */
export function settingsKeyForPath(user: SettingsViewer, pathname: string): string | null | undefined {
  const requested = requestedSettingsPage(pathname);
  if (requested === undefined) return undefined;
  return requested === null ? defaultSettingsPage(user) : resolveSettingsKey(user, requested);
}
