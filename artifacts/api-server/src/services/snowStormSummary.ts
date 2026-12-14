export type SnowfallStatus = "reported" | "trace" | "waiting" | "none_nearby";
export type StormSummaryKind = "serviced" | "check";
export type StormWorkMethod = "hand" | "snowblower" | "atv" | "plow" | "skid" | "ice_melt";

export interface StormSummaryFacts {
  snowStartedAt?: Date | string | null;
  snowEndedAt?: Date | string | null;
  obsStationName?: string | null;
  snowStationName?: string | null;
  snowDistanceMi?: number | null;
  snowfallIn?: number | null;
  snowfallLowIn?: number | null;
  snowfallHighIn?: number | null;
  snowfallObserverCount?: number | null;
  snowfallFlags?: string[] | null;
  snowfallStatus: SnowfallStatus;
  lowTempF?: number | null;
  peakGustMph?: number | null;
  refreeze?: boolean | null;
  walkTriggerInches?: number | null;
  hasRain?: boolean | null;
  hasSnow?: boolean | null;
  rainBeforeSnow?: boolean | null;
}

export interface StormSummaryWorkRow {
  method: StormWorkMethod;
  people: number;
  hours: number;
}

export interface StormSummaryWork {
  isSubTeam?: boolean;
  rows: StormSummaryWorkRow[];
  iceMeltLbs?: number | null;
}

export const STORM_SUMMARY_MAX_CHARS = 700;
const MOUNTAIN_TZ = "America/Denver";

const COMPASS_DIRS = new Set([
  "N", "S", "E", "W", "NE", "NW", "SE", "SW",
  "NNE", "NNW", "SSE", "SSW", "ENE", "ESE", "WNW", "WSW",
]);

function toDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatMountainTime(d: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: MOUNTAIN_TZ,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(d);
}

function formatMountainDate(d: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: MOUNTAIN_TZ,
    month: "short",
    day: "numeric",
  }).format(d);
}

function mountainDateKey(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: MOUNTAIN_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

/**
 * Normalizes ALL-CAPS ACIS observer names like "THORNTON 2.1 NE" to "Thornton 2.1 NE"
 * while preserving already mixed-case names.
 */
export function formatObserverName(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, " ");
  if (!trimmed) return "";
  // Preserve already mixed-case strings
  if (/[a-z]/.test(trimmed)) return trimmed;
  return trimmed
    .split(" ")
    .map(token => {
      if (COMPASS_DIRS.has(token) || /^\d/.test(token)) return token;
      return token.charAt(0) + token.slice(1).toLowerCase();
    })
    .join(" ");
}

export function formatCleanNumber(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1).replace(/\.0$/, "");
}

function formatHours(hours: number): string {
  const rounded = Math.round(hours * 100) / 100;
  const label = Number.isInteger(rounded) ? String(rounded) : String(rounded);
  return `${label} ${rounded === 1 ? "hour" : "hours"}`;
}

function formatLbs(lbs: number): string {
  const rounded = Math.round(lbs);
  return rounded.toLocaleString("en-US");
}

function joinClauses(clauses: string[]): string {
  if (clauses.length === 0) return "";
  if (clauses.length === 1) return clauses[0];
  if (clauses.length === 2) return `${clauses[0]} and ${clauses[1]}`;
  return `${clauses.slice(0, -1).join(", ")}, and ${clauses[clauses.length - 1]}`;
}

function buildWorkSentence(work: StormSummaryWork | null | undefined, kind: StormSummaryKind): string | null {
  if (kind === "check") {
    return "Our crew checked and measured the property; no plowing or shoveling was needed.";
  }
  if (!work) return null;

  const subject = work.isSubTeam ? "Our snow team" : "Our crew";
  const byMethod = new Map<StormWorkMethod, { people: number; hours: number }>();
  for (const row of work.rows ?? []) {
    if (!(row.hours > 0)) continue;
    const prev = byMethod.get(row.method);
    if (prev) {
      prev.hours += row.hours;
      prev.people = Math.max(prev.people, row.people);
    } else {
      byMethod.set(row.method, { people: Math.max(1, Math.round(row.people)), hours: row.hours });
    }
  }

  const methodOrder: StormWorkMethod[] = ["hand", "plow", "skid", "atv", "snowblower", "ice_melt"];
  const clauses: string[] = [];
  let headCountPrefix = "";

  for (const method of methodOrder) {
    const entry = byMethod.get(method);
    if (!entry) continue;
    const hrs = formatHours(entry.hours);
    if (method === "hand") {
      if (entry.people > 1 && clauses.length === 0) {
        headCountPrefix = ` of ${entry.people}`;
      }
      clauses.push(`cleared walks and entries for ${hrs}`);
    } else if (method === "plow") {
      clauses.push(`plowed for ${hrs}`);
    } else if (method === "skid") {
      clauses.push(`ran a skid loader for ${hrs}`);
    } else if (method === "atv") {
      clauses.push(`cleared with an ATV for ${hrs}`);
    } else if (method === "snowblower") {
      clauses.push(`ran snowblowers for ${hrs}`);
    } else if (method === "ice_melt") {
      clauses.push(`applied ice melt for ${hrs}`);
    }
  }

  if (work.iceMeltLbs != null && work.iceMeltLbs > 0) {
    clauses.push(`applied ${formatLbs(work.iceMeltLbs)} lb of ice melt`);
  }

  if (!clauses.length) return null;
  return `${subject}${headCountPrefix} ${joinClauses(clauses)}.`;
}

function truncateAtWordBoundary(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const limit = maxChars - 1; // leave room for ellipsis
  const slice = text.slice(0, limit);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace > limit * 0.6 ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[,;:\s]+$/, "")}\u2026`;
}

/**
 * Pure storm summary paragraph builder (§D).
 * Plain Mountain-time sentences, "about" for measured values, <= 700 chars, never prints "null".
 */
export function buildStormSummary(
  facts: StormSummaryFacts,
  work: StormSummaryWork | null | undefined,
  kind: StormSummaryKind,
): string {
  const sentences: string[] = [];

  // 1. Timing sentence (Mountain time)
  const start = toDate(facts.snowStartedAt);
  const end = toDate(facts.snowEndedAt);
  if (start && end) {
    const sameDay = mountainDateKey(start) === mountainDateKey(end);
    const startTime = formatMountainTime(start);
    const startDate = formatMountainDate(start);
    const endTime = formatMountainTime(end);
    const endPart = sameDay ? endTime : `${endTime} on ${formatMountainDate(end)}`;
    sentences.push(`Snow began around ${startTime} on ${startDate} and ended near ${endPart}.`);
  } else if (start) {
    sentences.push(`Snow began around ${formatMountainTime(start)} on ${formatMountainDate(start)}.`);
  }

  // 1b. Rain / rain-snow mix sentence (§C)
  const hasRain = facts.hasRain === true;
  const hasSnow = facts.hasSnow === true || start != null;
  if (hasRain && hasSnow) {
    sentences.push(facts.rainBeforeSnow ? "Rain changed to snow." : "Rain and snow mixed.");
  } else if (hasRain && !hasSnow) {
    const station = facts.obsStationName ? formatObserverName(facts.obsStationName) : "";
    sentences.push(station ? `Precipitation fell mostly as rain at ${station}.` : "Precipitation fell mostly as rain.");
  }

  // 2. Snowfall sentence (SB4b: area range, no station names or distances)
  const isPartial = Array.isArray(facts.snowfallFlags) && facts.snowfallFlags.includes("partial_reports");
  const partialClause = isPartial ? " (not every observer reported the full storm)" : "";
  const triggerClause =
    kind === "check" && facts.walkTriggerInches != null && Number.isFinite(facts.walkTriggerInches)
      ? `, close to the ${formatCleanNumber(facts.walkTriggerInches)}" trigger in your contract`
      : "";

  const low =
    facts.snowfallLowIn != null && Number.isFinite(facts.snowfallLowIn)
      ? facts.snowfallLowIn
      : facts.snowfallIn;
  const high =
    facts.snowfallHighIn != null && Number.isFinite(facts.snowfallHighIn)
      ? facts.snowfallHighIn
      : facts.snowfallIn;
  const observerCount =
    facts.snowfallObserverCount != null && Number.isFinite(facts.snowfallObserverCount)
      ? facts.snowfallObserverCount
      : low != null && high != null && formatCleanNumber(low) !== formatCleanNumber(high)
        ? 2
        : 1;

  if (
    facts.snowfallStatus === "reported" &&
    low != null &&
    Number.isFinite(low) &&
    high != null &&
    Number.isFinite(high)
  ) {
    const lowStr = formatCleanNumber(low);
    const highStr = formatCleanNumber(high);
    if (observerCount >= 2 && lowStr !== highStr) {
      sentences.push(
        `Official snowfall reports in the area ranged from about ${lowStr}" to ${highStr}"${triggerClause}${partialClause}.`,
      );
    } else {
      sentences.push(
        `Official snowfall reports in the area measured about ${lowStr}"${triggerClause}${partialClause}.`,
      );
    }
  } else if (facts.snowfallStatus === "trace") {
    sentences.push(`Official reports in the area showed only a trace of snow${partialClause}.`);
  } else if (facts.snowfallStatus === "waiting") {
    sentences.push("Snowfall totals from official observers were not yet reported.");
  } else {
    sentences.push("No official snowfall report was available within 10 miles.");
  }

  // 3. Temperature, refreeze, and wind sentence
  const hasLow = facts.lowTempF != null && Number.isFinite(facts.lowTempF);
  const hasGust = facts.peakGustMph != null && Number.isFinite(facts.peakGustMph) && facts.peakGustMph > 0;
  if (hasLow) {
    let line = `Temperatures fell to about ${Math.round(facts.lowTempF!)}\u00b0F`;
    if (facts.refreeze === true) {
      line += ", and walks refroze after the snow stopped";
    }
    if (hasGust) {
      line += `; winds gusted to about ${Math.round(facts.peakGustMph!)} mph`;
    }
    sentences.push(`${line}.`);
  } else if (hasGust) {
    sentences.push(`Winds gusted to about ${Math.round(facts.peakGustMph!)} mph.`);
  }

  // 4. Work sentence
  const workSentence = buildWorkSentence(work, kind);
  if (workSentence) {
    sentences.push(workSentence);
  }

  return truncateAtWordBoundary(sentences.join(" "), STORM_SUMMARY_MAX_CHARS);
}
