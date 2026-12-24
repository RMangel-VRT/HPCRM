import type { TFunction } from "i18next";
import type { SearchItem } from "../../../../../lib/db/src/globalSearch";

/** A stable status key in the viewer's language; a ticket's status is the company's own name. */
export function statusLabel(item: SearchItem, t: TFunction): string | null {
  if (!item.status) return null;
  if (item.type === "ticket") return item.status;
  const key = item.type === "contract" ? `rfpContracts.status.${item.status}` : `headerBar.search.status.${item.type}.${item.status}`;
  return t(key, { defaultValue: t("headerBar.search.status.unknown") });
}

export function subtitleText(item: SearchItem, t: TFunction): string | null {
  if (item.type !== "contract" || !item.line) return item.subtitle;
  return [item.subtitle, t(`headerBar.search.line.${item.line}`)].filter(Boolean).join(" · ");
}

/** Marks the typed text; for a phone number typed with different punctuation, marks the matching digits. */
export function Marked({ text, q }: { text: string; q: string }) {
  if (!q) return <>{text}</>;
  let start = text.toLowerCase().indexOf(q.toLowerCase()), end = start + q.length;
  if (start < 0 && !/\p{L}/u.test(q)) {
    let digits = q.replace(/\D/g, "");
    if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
    const at = [...text].flatMap((char, i) => /\d/.test(char) ? [i] : []);
    const found = digits.length >= 4 ? at.map(i => text[i]).join("").indexOf(digits) : -1;
    if (found >= 0) { start = at[found]; end = at[found + digits.length - 1] + 1; }
  }
  if (start < 0) return <>{text}</>;
  return <>{text.slice(0, start)}<mark className="rounded-sm bg-transparent font-bold text-inherit underline decoration-2 underline-offset-2">{text.slice(start, end)}</mark>{text.slice(end)}</>;
}
