import { POSTING_KEY_META, POSTING_KEYS } from "@workspace/db/revenue-grid";

const labels: Record<string, string> = Object.fromEntries(
  POSTING_KEYS.map((key) => [key, POSTING_KEY_META[key].documentLabel]),
);

export function categoryLabel(key: string): string {
  const label = labels[key];
  if (!label) throw new Error("INVALID_DOCUMENT_CATEGORY");
  return label;
}
