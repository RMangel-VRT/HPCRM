import { DEFAULT_SNOW_TRIGGERS } from "./ScopeEditor";

export const SNOW_DEPTH_KEYS = ["snowWalksInches", "snowDrivesInches"] as const;
export type SnowDepthKey = typeof SNOW_DEPTH_KEYS[number];
export const depthValue = (raw: string | number | null | undefined): number | null =>
  raw == null || raw === "" ? null : Number(raw);
export const validDepth = (value: number | null) => value === null || (Number.isFinite(value) && value >= 0 && value <= 48);

const small = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
  "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
function words(n: number): string {
  if (!Number.isInteger(n)) return String(n);
  if (n < 20) return small[n];
  const tens = ["", "", "Twenty", "Thirty", "Forty"][Math.floor(n / 10)];
  return tens + (n % 10 ? `-${small[n % 10].toLowerCase()}` : "");
}
export function generatedSnowTriggers(walks: number | null, drives: number | null): string {
  const clause = (n: number | null, area: string) => n === null ? null :
    n === 0 ? `Any accumulation (0”) on ${area}` : `${words(n)} ${n === 1 ? "inch" : "inches"} (${n}”) on ${area}`;
  return [clause(walks, "sidewalks and steps"), clause(drives, "streets and drives")].filter(Boolean).join(" & ");
}
interface TriggerDraft {
  form: string; snowTriggers: string; snowTriggersEdited?: boolean; snowTriggersGenerated?: boolean;
  snowWalksInches?: string | number | null; snowDrivesInches?: string | number | null;
}
/** Only our untouched default (or our last generated wording) can follow numeric edits. */
export function withSnowDepth<T extends TriggerDraft>(draft: T, key: SnowDepthKey, raw: string): T {
  const next = { ...draft, [key]: raw };
  const walks = depthValue(next.snowWalksInches), drives = depthValue(next.snowDrivesInches);
  if (draft.form === "ours" && !draft.snowTriggersEdited && validDepth(walks) && validDepth(drives) &&
      (draft.snowTriggers === DEFAULT_SNOW_TRIGGERS ||
       (draft.snowTriggersGenerated === true &&
        draft.snowTriggers === generatedSnowTriggers(depthValue(draft.snowWalksInches), depthValue(draft.snowDrivesInches))))) {
    next.snowTriggers = generatedSnowTriggers(walks, drives);
    next.snowTriggersGenerated = true;
  }
  return next;
}
