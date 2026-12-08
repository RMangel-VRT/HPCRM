import { format } from "date-fns";
import { companyToday, parseCalendarDate } from "@/lib/schedulingStatus";

const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const US_SLASH_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

function isValidCalendarYmd(year: number, month: number, day: number): boolean {
  if (year < 1900 || year > 2999 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function toYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Parses a stored date field value into a strict `yyyy-mm-dd` calendar string
 * without UTC interpretation. Accepts canonical `yyyy-mm-dd` and legacy US
 * `m/d/yyyy` (e.g. `12/6/2027`). Returns `null` for unparseable legacy text.
 */
export function parseFlexibleCalendarDate(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;

  const ymdMatch = YMD_RE.exec(trimmed);
  if (ymdMatch) {
    const year = Number(ymdMatch[1]);
    const month = Number(ymdMatch[2]);
    const day = Number(ymdMatch[3]);
    return isValidCalendarYmd(year, month, day) ? toYmd(year, month, day) : null;
  }

  const slashMatch = US_SLASH_RE.exec(trimmed);
  if (slashMatch) {
    const month = Number(slashMatch[1]);
    const day = Number(slashMatch[2]);
    const year = Number(slashMatch[3]);
    return isValidCalendarYmd(year, month, day) ? toYmd(year, month, day) : null;
  }

  return null;
}

/**
 * Formats a ticket date field as a Colorado/calendar date (`Dec 6, 2026`)
 * without ever parsing `yyyy-mm-dd` as UTC midnight. Unparseable legacy text
 * is returned unchanged so nothing is hidden or lost.
 */
export function formatTicketDateField(raw: string | null | undefined): string {
  if (!raw) return "";
  const ymd = parseFlexibleCalendarDate(raw);
  if (!ymd) return raw;
  return format(parseCalendarDate(ymd), "MMM d, yyyy");
}

/**
 * Returns the absolute number of calendar days between `ymd` and today in
 * America/Denver when that distance exceeds 60 days; otherwise `null`.
 */
export function dateDistanceWarningDays(
  ymd: string | null | undefined,
  now: Date = new Date(),
): number | null {
  const normalized = parseFlexibleCalendarDate(ymd);
  if (!normalized) return null;
  const todayYmd = companyToday(now);
  const [y1, m1, d1] = todayYmd.split("-").map(Number);
  const [y2, m2, d2] = normalized.split("-").map(Number);
  const diffDays = Math.round(
    (Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000,
  );
  const absDays = Math.abs(diffDays);
  return absDays > 60 ? absDays : null;
}
