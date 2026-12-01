import type { CSSProperties } from "react";
import type { AgreementLine, DetailTerm } from "./contractTypes";

/** CI3: one source for every color meaning on the contract page. */
export const TONE = {
  green: "var(--ts-done)", // landscape, signed/active, paid, Grounds maintenance line
  blue: "var(--ts-active)", // snow, In QuickBooks (issued), next season
  amber: "var(--ts-waiting)", // waiting: draft invoice, renewal due, sent/unsigned
  red: "var(--ts-lost)", // lost or error
  grey: "var(--ts-open)", // neutral, fees, not billed yet, past seasons
  chem: "hsl(var(--chart-2))", // chemical line
} as const;
export type ToneName = keyof typeof TONE;

/** Soft chip style in a tone (shared with ContractBadges). */
export const tint = (color: string, pct = 14): CSSProperties => ({
  color: "hsl(var(--foreground))",
  backgroundColor: `color-mix(in srgb, ${color} ${pct}%, transparent)`,
  borderColor: `color-mix(in srgb, ${color} 40%, transparent)`,
});
/** Light background wash in a tone, over the card color. */
export const wash = (color: string, pct = 8) => `color-mix(in srgb, ${color} ${pct}%, hsl(var(--card)))`;

/** Header band: lighter than the main nav (--sidebar 150 10% 24%). */
export const BAND = "hsl(150 9% 33%)";
export const BAND_ARCHIVED = "hsl(150 3% 42%)";
export const BAND_ARCHIVED_EDGE = "hsl(150 3% 62%)";
export const BAND_HATCH = "repeating-linear-gradient(135deg, rgb(255 255 255 / .06) 0 8px, transparent 8px 16px)";

export const lineTone = (line: AgreementLine) => (line === "snow" ? TONE.blue : TONE.green);
/** 4px bottom edge naming the agreement line; "both" splits left to right. */
export const lineEdge = (line: AgreementLine) =>
  line === "both" ? `linear-gradient(90deg, ${TONE.green} 50%, ${TONE.blue} 50%)` : lineTone(line);

/** Billing line swatch colors follow the approved mockup, including blue for other contract lines. */
export function billingLineTone(lines: { name: string; fee: boolean }[], name: string): string {
  const l = lines.find(x => x.name === name);
  if (!l || l.fee) return TONE.grey;
  const n = name.toLowerCase();
  if (n.includes("snow")) return TONE.blue;
  if (n.includes("chemical") || n.includes("fertili") || n.includes("weed")) return TONE.chem;
  if (n.includes("ground") || n.includes("maintenance") || n.includes("landscape")) return TONE.green;
  return TONE.blue;
}

export const invoiceTone = (status: string | null) =>
  status === "draft" ? TONE.amber : status === "issued" ? TONE.blue : status === "paid" ? TONE.green : TONE.grey;

export type SeasonTagKey = "active" | "signed" | "renewed" | "ended" | "next" | "renewalDraft" | "draft" | "sent" | "lost" | "cancelled";
/** Season selector tag: Active green, Renewed/Ended grey, Next or renewal draft blue, Sent amber, Lost/cancelled red. */
export function seasonTag(t: DetailTerm, current: DetailTerm | undefined): { key: SeasonTagKey; tone: string } {
  const later = !!current && t.id !== current.id && t.startDate > current.startDate;
  switch (t.displayStatus) {
    case "active": return { key: "active", tone: TONE.green };
    case "signed": return later ? { key: "next", tone: TONE.blue } : { key: "signed", tone: TONE.green };
    case "renewed": return { key: "renewed", tone: TONE.grey };
    case "expired": case "ended_early": return { key: "ended", tone: TONE.grey };
    case "sent": return { key: "sent", tone: TONE.amber };
    case "draft": return later ? { key: "renewalDraft", tone: TONE.blue } : { key: "draft", tone: TONE.blue };
    case "lost": return { key: "lost", tone: TONE.red };
    case "cancelled": return { key: "cancelled", tone: TONE.red };
    default: return { key: "ended", tone: TONE.grey };
  }
}

/** Page-scoped overrides for badges/chips/buttons inside the header band (other pages untouched). */
export const BAND_CSS = `
.hp-band{transition:background-color .25s ease,opacity .25s ease}
.hp-band [data-testid^="badge-line"],.hp-band [data-testid^="chip-"]{color:#fff!important;background:rgb(255 255 255 / .16)!important;background-image:none!important;border-color:rgb(255 255 255 / .45)!important}
.hp-band [data-testid^="pill-status"]{color:#fff;background:rgb(255 255 255 / .16);border:1px solid rgb(255 255 255 / .45);border-radius:9999px;padding:2px 8px}
.hp-band [data-testid^="pill-status"]>span[aria-hidden]{background:var(--hp-dot)!important}
.hp-band a{color:inherit}
.hp-band .hp-out{background:transparent;border-color:rgb(255 255 255 / .6);color:#fff}
.hp-band .hp-out:hover:not(:disabled){background:rgb(255 255 255 / .12);color:#fff}
.hp-band .hp-pri{background:#fff;border-color:#fff;color:hsl(150 9% 25%)}
.hp-band .hp-pri:hover:not(:disabled){background:hsl(150 5% 92%)}
.hp-band [data-testid="button-contracted-services-pdf"]{background:transparent;border-color:rgb(255 255 255 / .6);color:#fff}
.hp-band [data-testid="button-contracted-services-pdf"]:hover{background:rgb(255 255 255 / .12);color:#fff}
.hp-band .hp-pop{color:hsl(var(--popover-foreground))}
.hp-band .hp-pop [data-testid^="pill-status"]{color:inherit}
.hp-stamp{transform:rotate(-4deg)}
.hp-clamp{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
@media (max-width:639px){.hp-band .hp-out,.hp-band [data-testid="button-contracted-services-pdf"]{padding-left:8px;padding-right:8px;font-size:12px}}
@media (prefers-reduced-motion: reduce){.hp-band{transition:none}}
`;
