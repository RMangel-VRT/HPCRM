import type { SnowMethod } from "./snowPlanContracts";

export const DEFAULT_ACCUMULATION_CHECK_CENTS = 7500;
export const DEFAULT_ACCUMULATION_CHECK_DETAIL = "Storm near the trigger depth; property checked and measured, no service needed";
export const DEFAULT_ACCUMULATION_CHECK_MEMO =
  "Accumulation check: our crew visited and measured the property during this storm. Snow depth was not confirmed to meet your contract's trigger at the time of the visit, so no plowing or shoveling was performed.";
export const ACCUMULATION_CHECK_SCOPES = ["unserviced", "all"] as const;
export type AccumulationCheckScope = typeof ACCUMULATION_CHECK_SCOPES[number];

export const SNOW_BILLING_LINE_KINDS = ["service", "ice_melt", "check", "added"] as const;
export type SnowBillingLineKind = typeof SNOW_BILLING_LINE_KINDS[number];

export const SNOW_BILLING_FLAGS = ["no_rate", "minimum_unparsed"] as const;
export type SnowBillingFlag = typeof SNOW_BILLING_FLAGS[number];

export const SNOW_METHOD_RATE_KEYS: Record<SnowMethod, string> = {
  hand: "rate_hand_shovel",
  snowblower: "rate_snowblower",
  atv: "rate_atv",
  plow: "rate_plow_truck",
  skid: "rate_skid_loader",
  ice_melt: "rate_ice_melt_application",
};
export const ICE_MELT_POUNDS_RATE_KEY = "rate_ice_melt";
export const HOLIDAY_RATE_KEY = "rate_holiday";

const DEFAULT_METHOD_LABELS: Record<SnowMethod, string> = {
  hand: "Hand shovel",
  snowblower: "Snowblower",
  atv: "ATV",
  plow: "Plow truck",
  skid: "Skid loader",
  ice_melt: "Ice melt application",
};

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export interface PricingTermRate {
  rateKey: string;
  label: string;
  unit?: string | null;
  minimum?: string | null;
  priceCents: number | null;
  priceText?: string | null;
}

export interface PricedSnowLine {
  rateKey: string;
  description: string;
  detail: string;
  quantity: string;
  unit: string;
  rateCents: number | null;
  flags: SnowBillingFlag[];
  holidayApplied: boolean;
}

/** Exact decimal-to-hundredths integer parser; avoids binary float drift. */
export function parseDecimalToHundredths(value: string | number): number {
  const raw = typeof value === "number" ? value.toFixed(2) : String(value).trim();
  if (!/^\d+(\.\d+)?$/.test(raw)) {
    throw new RangeError(`Invalid non-negative decimal quantity: ${value}`);
  }
  const [whole, frac = ""] = raw.split(".");
  const padded = (frac + "00").slice(0, 3);
  const two = Number(padded.slice(0, 2));
  const third = padded.length > 2 ? Number(padded[2]) : 0;
  return Number(whole) * 100 + two + (third >= 5 ? 1 : 0);
}

/** Canonical numeric(12,2) string representation (e.g. "48.00"). */
export function formatHundredthsDb(hundredths: number): string {
  const safe = Math.max(0, Math.round(hundredths));
  const whole = Math.floor(safe / 100);
  const rem = safe % 100;
  return `${whole}.${String(rem).padStart(2, "0")}`;
}

/** Human-friendly quantity string without unnecessary trailing zeros (e.g. "48", "1.5", "1.25"). */
export function formatHundredthsDisplay(hundredths: number): string {
  const safe = Math.max(0, Math.round(hundredths));
  const whole = Math.floor(safe / 100);
  const rem = safe % 100;
  if (rem === 0) return String(whole);
  if (rem % 10 === 0) return `${whole}.${rem / 10}`;
  return `${whole}.${String(rem).padStart(2, "0")}`;
}

export function formatQuantityDisplay(quantity: string | number): string {
  return formatHundredthsDisplay(parseDecimalToHundredths(quantity));
}

/** Exact integer-cent line total from a numeric quantity string and integer rateCents. */
export function computeLineAmountCents(quantity: string | number, rateCents: number | null): number | null {
  if (rateCents == null) return null;
  const qtyH = BigInt(parseDecimalToHundredths(quantity));
  const rate = BigInt(rateCents);
  return Number((qtyH * rate + 50n) / 100n);
}

/** Format YYYY-MM-DD as "Mon d, yyyy" (e.g. "Dec 2, 2026") without host-timezone conversion. */
export function formatStormDateLabel(dateYmd: string): string {
  const match = dateYmd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return dateYmd;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const mon = SHORT_MONTHS[month - 1];
  if (!mon) return dateYmd;
  return `${mon} ${day}, ${year}`;
}

function easterSunday(year: number): { month: number; day: number } {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { month, day };
}

function thanksgivingDay(year: number): number {
  const nov1Dow = new Date(Date.UTC(year, 10, 1)).getUTCDay();
  const firstThursday = 1 + ((4 - nov1Dow + 7) % 7);
  return firstThursday + 21;
}

/** Returns the holiday name if the Colorado calendar date (YYYY-MM-DD) is one of the 6 snow holidays, else null. */
export function snowHolidayName(dateYmd: string): string | null {
  const match = dateYmd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month === 1 && day === 1) return "New Year's Day";
  if (month === 12 && day === 24) return "Christmas Eve";
  if (month === 12 && day === 25) return "Christmas Day";
  if (month === 12 && day === 31) return "New Year's Eve";
  if (month === 11 && day === thanksgivingDay(year)) return "Thanksgiving";
  const easter = easterSunday(year);
  if (month === easter.month && day === easter.day) return "Easter Sunday";
  return null;
}

const HOLIDAY_MULTIPLIER_RE = /([\d.]+)\s*x/i;

export function parseHolidayMultiplier(priceText: string | null | undefined): { display: string; num: bigint; scale: bigint } | null {
  if (!priceText) return null;
  const match = priceText.match(HOLIDAY_MULTIPLIER_RE);
  if (!match) return null;
  const raw = match[1];
  if (!/^\d+(\.\d+)?$/.test(raw)) return null;
  const [whole, frac = ""] = raw.split(".");
  const scale = 10n ** BigInt(frac.length);
  const num = BigInt(whole) * scale + (frac ? BigInt(frac) : 0n);
  if (num <= 0n) return null;
  return { display: raw, num, scale };
}

export function applyHolidayMultiplierCents(rateCents: number, parsed: { num: bigint; scale: bigint }): number {
  const product = BigInt(rateCents) * parsed.num;
  return Number((product + parsed.scale / 2n) / parsed.scale);
}

const MINIMUM_RE = /(\d[\d,]*)\s*(hour|lb)s?\s+minimum/i;
const INCREMENT_RE = /billed in (\d+)-minute increments/i;

export interface ParsedMinimum {
  minValue: number | null;
  incrementMinutes: number | null;
  unparsed: boolean;
}

export function parseMinimumRule(minimumText: string | null | undefined, expectedUnit: "hour" | "lb"): ParsedMinimum {
  if (!minimumText || !minimumText.trim()) {
    return { minValue: null, incrementMinutes: null, unparsed: false };
  }
  const text = minimumText.trim();
  const minMatch = text.match(MINIMUM_RE);
  const incMatch = text.match(INCREMENT_RE);

  if (!minMatch && !incMatch) {
    return { minValue: null, incrementMinutes: null, unparsed: true };
  }

  let minValue: number | null = null;
  if (minMatch) {
    const unit = minMatch[2].toLowerCase();
    if (unit !== expectedUnit) {
      return { minValue: null, incrementMinutes: null, unparsed: true };
    }
    const parsed = Number(minMatch[1].replace(/,/g, ""));
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      return { minValue: null, incrementMinutes: null, unparsed: true };
    }
    minValue = parsed;
  }

  let incrementMinutes: number | null = null;
  if (incMatch) {
    if (expectedUnit !== "hour") {
      return { minValue: null, incrementMinutes: null, unparsed: true };
    }
    const mins = Number(incMatch[1]);
    if (!Number.isSafeInteger(mins) || mins <= 0) {
      return { minValue: null, incrementMinutes: null, unparsed: true };
    }
    incrementMinutes = mins;
  }

  return { minValue, incrementMinutes, unparsed: false };
}

/** Rounds hours (in integer hundredths) up to an N-minute increment using exact integer arithmetic. */
export function roundUpHoursToIncrement(hoursHundredths: number, incrementMinutes: number): number {
  if (hoursHundredths <= 0) return 0;
  const denom = 5 * incrementMinutes;
  const steps = Math.floor((hoursHundredths * 3 + denom - 1) / denom);
  return Math.round((steps * incrementMinutes * 100) / 60);
}

export function priceServiceWorkLine(input: {
  method: SnowMethod;
  people: number;
  hours: string | number;
  rates: readonly PricingTermRate[];
  stormDate: string;
}): PricedSnowLine {
  const rateKey = SNOW_METHOD_RATE_KEYS[input.method];
  const rateRow = input.rates.find(r => r.rateKey === rateKey) ?? null;
  const label = rateRow?.label?.trim() || DEFAULT_METHOD_LABELS[input.method];
  const rawHoursH = parseDecimalToHundredths(input.hours);
  const parsedMin = parseMinimumRule(rateRow?.minimum, "hour");
  const flags: SnowBillingFlag[] = [];

  let billedHoursH = rawHoursH;
  let incrementApplied = false;
  let minApplied = false;
  let lineQtyH: number;

  if (parsedMin.unparsed) {
    flags.push("minimum_unparsed");
    lineQtyH = input.method === "hand" ? rawHoursH * input.people : rawHoursH;
  } else {
    if (parsedMin.incrementMinutes != null && rawHoursH > 0) {
      billedHoursH = roundUpHoursToIncrement(rawHoursH, parsedMin.incrementMinutes);
      incrementApplied = billedHoursH > rawHoursH;
    }
    const preMinQtyH = input.method === "hand" ? billedHoursH * input.people : billedHoursH;
    const minH = parsedMin.minValue != null ? parsedMin.minValue * 100 : null;
    if (minH != null && rawHoursH > 0 && preMinQtyH < minH) {
      lineQtyH = minH;
      minApplied = true;
    } else {
      lineQtyH = preMinQtyH;
    }
  }

  let rateCents: number | null = null;
  let holidayDisplay: string | null = null;

  if (!rateRow || rateRow.priceCents == null) {
    flags.push("no_rate");
  } else {
    rateCents = rateRow.priceCents;
    if (snowHolidayName(input.stormDate)) {
      const holidayRow = input.rates.find(r => r.rateKey === HOLIDAY_RATE_KEY);
      const mult = parseHolidayMultiplier(holidayRow?.priceText);
      if (mult) {
        rateCents = applyHolidayMultiplierCents(rateRow.priceCents, mult);
        holidayDisplay = mult.display;
      }
    }
  }

  const rawHoursDisplay = formatHundredthsDisplay(rawHoursH);
  const description = input.method === "hand"
    ? `${label} \u2013 ${input.people} ${input.people === 1 ? "person" : "people"} \u00d7 ${rawHoursDisplay} hr`
    : `${label} \u2013 ${rawHoursDisplay} hr`;

  const detailParts: string[] = [`${rawHoursDisplay} hr on site`];
  if (incrementApplied && parsedMin.incrementMinutes != null) {
    detailParts.push(`billed in ${parsedMin.incrementMinutes}-minute increments`);
  }
  if (minApplied && parsedMin.minValue != null) {
    detailParts.push(`${parsedMin.minValue}-hr minimum applied`);
  }
  if (holidayDisplay) {
    detailParts.push(`Holiday rate ${holidayDisplay}\u00d7`);
  }

  return {
    rateKey,
    description,
    detail: detailParts.join("; "),
    quantity: formatHundredthsDb(lineQtyH),
    unit: "HR",
    rateCents,
    flags,
    holidayApplied: holidayDisplay !== null,
  };
}

export function priceIceMeltLine(input: {
  pounds: string | number;
  rates: readonly PricingTermRate[];
}): PricedSnowLine {
  const rateRow = input.rates.find(r => r.rateKey === ICE_MELT_POUNDS_RATE_KEY) ?? null;
  const rawLbsH = parseDecimalToHundredths(input.pounds);
  const parsedMin = parseMinimumRule(rateRow?.minimum, "lb");
  const flags: SnowBillingFlag[] = [];

  let lineQtyH = rawLbsH;
  let minApplied = false;

  if (parsedMin.unparsed) {
    flags.push("minimum_unparsed");
  } else if (parsedMin.minValue != null && rawLbsH > 0) {
    const minH = parsedMin.minValue * 100;
    if (rawLbsH < minH) {
      lineQtyH = minH;
      minApplied = true;
    }
  }

  let rateCents: number | null = null;
  if (!rateRow || rateRow.priceCents == null) {
    flags.push("no_rate");
  } else {
    rateCents = rateRow.priceCents;
  }

  const rawLbsDisplay = formatHundredthsDisplay(rawLbsH);
  const description = `Ice melt \u2013 ${rawLbsDisplay} lb`;
  const detailParts: string[] = [`${rawLbsDisplay} lb applied`];
  if (minApplied && parsedMin.minValue != null) {
    detailParts.push(`${parsedMin.minValue.toLocaleString("en-US")}-lb minimum applied`);
  }

  return {
    rateKey: ICE_MELT_POUNDS_RATE_KEY,
    description,
    detail: detailParts.join("; "),
    quantity: formatHundredthsDb(lineQtyH),
    unit: "LB",
    rateCents,
    flags,
    holidayApplied: false,
  };
}

export function buildAccumulationCheckLineSpec(input: {
  stormDate: string;
  rateCents: number;
  detail?: string | null;
}): { description: string; detail: string; quantity: string; unit: string; rateCents: number } {
  return {
    description: `Accumulation check \u2013 ${formatStormDateLabel(input.stormDate)}`,
    detail: input.detail?.trim() || DEFAULT_ACCUMULATION_CHECK_DETAIL,
    quantity: "1.00",
    unit: "EA",
    rateCents: input.rateCents,
  };
}
