import { SNOW_GUIDE_SENTENCE_START } from "../../../../lib/db/src/snowGuideContracts";
import { and, asc, eq, inArray } from "drizzle-orm";
import {
  customers,
  invoiceLines,
  invoices,
  snowBillingLines,
  snowEvents,
  snowRunStops,
  snowStopWork,
  snowStormWeather,
  snowTeams,
  type SnowEvent,
  type SnowStormWeather,
} from "@workspace/db";
import { db, type AppTransaction } from "../db";
import { addCalendarDays, companyToday, companyWallTime } from "../lib/companyDay";
import { customerContractProjector, loadCustomerContractInputs } from "../lib/customerContractSummary";
import { resolveCustomerWeatherLocation, WeatherLocationError } from "../lib/weatherLocation";
import {
  ACIS_BBOX_PAD_DEG,
  ACIS_TIMEOUT_MS,
  dailySnowfall,
  haversineMiles,
  hourlyObservations,
  nearestStations,
  type DailySnowfallStation,
  type NoaaFetchOptions,
  type NormalizedHourlyObservation,
  type StationCacheStore,
} from "./noaaWeather";
import {
  buildStormSummary,
  formatCleanNumber,
  formatObserverName,
  type SnowfallStatus,
  type StormSummaryWork,
  type StormWorkMethod,
} from "./snowStormSummary";
import { requireStorm } from "./snowRuns";
import { lockSnowCompany, SnowError } from "./snowTeams";
import { mutateDraft } from "./invoices";

type Connection = typeof db | AppTransaction;

export const SNOWFALL_PRIMARY_DISTANCE_MI = 5;
export const SNOWFALL_MAX_DISTANCE_MI = 10;
export const SNOWFALL_MIN_PRIMARY_OBSERVERS = 3;
export const SNOWFALL_OUTLIER_MIN_CANDIDATES = 4;
export const SNOWFALL_OUTLIER_MIN_REMAINING = 2;
export const SNOWFALL_WAITING_HOURS = 36;
export const STORM_WEATHER_CONCURRENCY = 4;

export type StormWeatherStatus = "idle" | "running" | "done" | "failed";

let stormWeatherFetchOverride: typeof fetch | null = null;
export function setStormWeatherFetchOverride(fn: typeof fetch | null): void {
  stormWeatherFetchOverride = fn;
}
export function getStormWeatherFetchOverride(): typeof fetch | null {
  return stormWeatherFetchOverride;
}

export interface StormWeatherRefreshOptions extends NoaaFetchOptions {
  cache?: StationCacheStore | null;
  mapboxToken?: string;
  alreadyClaimed?: boolean;
}

export interface SnowStormWeatherDto {
  id: string;
  companyId: string;
  snowEventId: string;
  customerId: string;
  lat: number | null;
  lng: number | null;
  obsStationId: string | null;
  obsStationName: string | null;
  obsDistanceMi: number | null;
  snowStationId: string | null;
  snowStationName: string | null;
  snowDistanceMi: number | null;
  snowfallIn: number | null;
  snowfallLowIn: number | null;
  snowfallHighIn: number | null;
  snowfallObserverCount: number | null;
  snowfallFlags: string[];
  snowfallStatus: SnowfallStatus;
  snowStartedAt: string | null;
  snowEndedAt: string | null;
  lowTempF: number | null;
  peakGustMph: number | null;
  refreeze: boolean | null;
  summaryText: string | null;
  generatedSummaryText: string | null;
  summaryEdited: boolean;
  weatherUpdatedAfterEdit: boolean;
  pendingSummaryText: string | null;
  errorCode: "no_location" | "weather_failed" | null;
  errorMessage: string | null;
  fetchedAt: string;
}

export function toStormWeatherDto(row: SnowStormWeather): SnowStormWeatherDto {
  return {
    id: row.id,
    companyId: row.companyId,
    snowEventId: row.snowEventId,
    customerId: row.customerId,
    lat: row.lat ?? null,
    lng: row.lng ?? null,
    obsStationId: row.obsStationId ?? null,
    obsStationName: row.obsStationName ?? null,
    obsDistanceMi: row.obsDistanceMi ?? null,
    snowStationId: row.snowStationId ?? null,
    snowStationName: row.snowStationName ?? null,
    snowDistanceMi: row.snowDistanceMi ?? null,
    snowfallIn: row.snowfallIn ?? null,
    snowfallLowIn: row.snowfallLowIn ?? null,
    snowfallHighIn: row.snowfallHighIn ?? null,
    snowfallObserverCount: row.snowfallObserverCount ?? null,
    snowfallFlags: Array.isArray(row.snowfallFlags) ? row.snowfallFlags : [],
    snowfallStatus: row.snowfallStatus,
    snowStartedAt: row.snowStartedAt ? row.snowStartedAt.toISOString() : null,
    snowEndedAt: row.snowEndedAt ? row.snowEndedAt.toISOString() : null,
    lowTempF: row.lowTempF ?? null,
    peakGustMph: row.peakGustMph ?? null,
    refreeze: row.refreeze ?? null,
    summaryText: row.summaryText ?? null,
    generatedSummaryText: row.generatedSummaryText ?? null,
    summaryEdited: row.summaryEdited,
    weatherUpdatedAfterEdit: row.weatherUpdatedAfterEdit,
    pendingSummaryText: row.pendingSummaryText ?? null,
    errorCode: row.errorCode ?? null,
    errorMessage: row.errorMessage ?? null,
    fetchedAt: row.fetchedAt.toISOString(),
  };
}

/**
 * Computes the storm observation window:
 * start = eventStartDateTime - 3h, end = (eventEndDateTime ?? start + 24h) + 12h.
 */
export function computeStormWeatherWindow(event: Pick<SnowEvent, "eventStartDateTime" | "eventEndDateTime">): {
  startUtc: Date;
  endUtc: Date;
  effectiveEndUtc: Date;
} {
  const startMs = event.eventStartDateTime.getTime();
  const effectiveEndMs = event.eventEndDateTime
    ? event.eventEndDateTime.getTime()
    : startMs + 24 * 60 * 60 * 1000;
  return {
    startUtc: new Date(startMs - 3 * 60 * 60 * 1000),
    endUtc: new Date(effectiveEndMs + 12 * 60 * 60 * 1000),
    effectiveEndUtc: new Date(effectiveEndMs),
  };
}

/**
 * Returns every Mountain-time observer report date (YYYY-MM-DD) whose 24-hour
 * observation window (D-1 07:00 to D 07:00 America/Denver) overlaps the storm
 * from eventStartDateTime to eventEndDateTime (or start + 24h).
 */
export function computeSnowfallObserverDates(
  event: Pick<SnowEvent, "eventStartDateTime" | "eventEndDateTime">,
): string[] {
  const startMs = event.eventStartDateTime.getTime();
  const effectiveEnd = event.eventEndDateTime
    ?? new Date(startMs + 24 * 60 * 60 * 1000);
  const effectiveEndMs = effectiveEnd.getTime();

  const startDay = companyToday(event.eventStartDateTime);
  const endDay = companyToday(effectiveEnd);
  const lastCandidateDay = addCalendarDays(endDay, 1);

  const dates: string[] = [];
  let cur = startDay;
  for (let i = 0; i < 30; i++) {
    const winStartMs = companyWallTime(addCalendarDays(cur, -1), 7).getTime();
    const winEndMs = companyWallTime(cur, 7).getTime();
    const overlaps =
      effectiveEndMs > startMs
        ? startMs < winEndMs && effectiveEndMs > winStartMs
        : startMs >= winStartMs && startMs < winEndMs;
    if (overlaps) {
      dates.push(cur);
    }
    if (cur >= lastCandidateDay) break;
    cur = addCalendarDays(cur, 1);
  }
  return dates;
}

/**
 * Extracts storm hourly facts from a sorted normalized observation series.
 */
export function extractHourlyStormFacts(observations: NormalizedHourlyObservation[]): {
  snowStartedAt: Date | null;
  snowEndedAt: Date | null;
  lowTempF: number | null;
  peakGustMph: number | null;
  refreeze: boolean | null;
  hasRain: boolean;
  hasSnow: boolean;
  rainBeforeSnow: boolean;
} {
  if (!observations.length) {
    return {
      snowStartedAt: null,
      snowEndedAt: null,
      lowTempF: null,
      peakGustMph: null,
      refreeze: null,
      hasRain: false,
      hasSnow: false,
      rainBeforeSnow: false,
    };
  }

  const sorted = [...observations].sort((a, b) => a.at.localeCompare(b.at));
  const snowObs = sorted.filter(o => o.snowing);
  const rainObs = sorted.filter(o => o.raining);
  const snowStartedAt = snowObs.length > 0 ? new Date(snowObs[0].at) : null;
  const snowEndedAt = snowObs.length > 0 ? new Date(snowObs[snowObs.length - 1].at) : null;
  const hasSnow = snowObs.length > 0;
  const hasRain = rainObs.length > 0;
  const rainBeforeSnow =
    hasRain &&
    hasSnow &&
    Date.parse(rainObs[0].at) < Date.parse(snowObs[0].at) &&
    Date.parse(rainObs[rainObs.length - 1].at) <= Date.parse(snowObs[snowObs.length - 1].at);

  let lowTemp: number | null = null;
  let maxGust: number | null = null;
  let maxWind: number | null = null;

  for (const obs of sorted) {
    if (obs.tempF != null && (lowTemp == null || obs.tempF < lowTemp)) {
      lowTemp = obs.tempF;
    }
    if (obs.windGustMph != null && (maxGust == null || obs.windGustMph > maxGust)) {
      maxGust = obs.windGustMph;
    }
    if (obs.windMph != null && (maxWind == null || obs.windMph > maxWind)) {
      maxWind = obs.windMph;
    }
  }

  const effectivePeakWind = maxGust ?? maxWind;

  let refreeze: boolean | null = null;
  if (snowEndedAt) {
    const endMs = snowEndedAt.getTime();
    const endHourBucket = Math.floor(endMs / 3600000);
    const freezingHours = new Set<number>();
    for (const obs of sorted) {
      const obsMs = Date.parse(obs.at);
      if (obsMs > endMs && obs.tempF != null && obs.tempF <= 32) {
        // Airport stations can report every five minutes; count distinct hourly periods.
        const bucket = Math.floor(obsMs / 3600000);
        if (bucket > endHourBucket) freezingHours.add(bucket);
      }
    }
    refreeze = freezingHours.size >= 2;
  }

  return {
    snowStartedAt,
    snowEndedAt,
    lowTempF: lowTemp != null ? Math.round(lowTemp) : null,
    peakGustMph: effectivePeakWind != null ? Math.round(effectivePeakWind) : null,
    refreeze,
    hasRain,
    hasSnow,
    rainBeforeSnow,
  };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function medianValue(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

export interface SnowfallDroppedOutlier {
  name: string;
  totalIn: number;
  distanceMi: number;
}

export interface StormSnowfallSelection {
  snowStationId: string | null;
  snowStationName: string | null;
  snowDistanceMi: number | null;
  snowfallIn: number | null;
  snowfallLowIn: number | null;
  snowfallHighIn: number | null;
  snowfallObserverCount: number | null;
  snowfallFlags: string[];
  snowfallStatus: SnowfallStatus;
  searchRadiusMi: number | null;
  droppedOutliers: SnowfallDroppedOutlier[];
}

/**
 * Selects area-range snowfall from nearby ACIS observers (SB4b §C):
 * 1. Complete observers (value or T for every covered date) within 5 mi;
 *    widens to 10 mi if fewer than 3 qualify.
 * 2. When 4+ candidates qualify, drops outliers below half or above double
 *    the median, never dropping below 2 candidates.
 * 3. Stores low/high range, observer count, and median (snowfallIn).
 * 4. If no complete observers exist within 10 mi, falls back to partial
 *    reports (summing only reported dates) and adds the 'partial_reports' flag.
 * 5. Otherwise returns 'waiting' (< 36h since storm end) or 'none_nearby'.
 */
export function selectStormSnowfall(
  stations: DailySnowfallStation[],
  dates: string[],
  effectiveEndUtc: Date,
  now: Date,
): StormSnowfallSelection {
  interface Candidate {
    station: DailySnowfallStation;
    totalIn: number;
    hasTrace: boolean;
    presentCount: number;
    isComplete: boolean;
  }

  const evaluated: Candidate[] = [];
  for (const station of stations) {
    if (station.distanceMi > SNOWFALL_MAX_DISTANCE_MI) continue;
    let presentCount = 0;
    let hasTrace = false;
    let sum = 0;
    for (const d of dates) {
      const val = station.values[d];
      if (!val) continue;
      presentCount++;
      if (val.trace) hasTrace = true;
      sum += val.valueIn;
    }
    if (presentCount === 0) continue;
    evaluated.push({
      station,
      totalIn: round1(sum),
      hasTrace,
      presentCount,
      isComplete: dates.length > 0 && presentCount === dates.length,
    });
  }

  let pool: Candidate[] = [];
  let searchRadiusMi: number = SNOWFALL_PRIMARY_DISTANCE_MI;
  let isPartialFallback = false;

  const complete5 = evaluated.filter(c => c.isComplete && c.station.distanceMi <= SNOWFALL_PRIMARY_DISTANCE_MI);
  if (complete5.length >= SNOWFALL_MIN_PRIMARY_OBSERVERS) {
    pool = complete5;
    searchRadiusMi = SNOWFALL_PRIMARY_DISTANCE_MI;
  } else {
    const complete10 = evaluated.filter(c => c.isComplete && c.station.distanceMi <= SNOWFALL_MAX_DISTANCE_MI);
    if (complete10.length > 0) {
      pool = complete10;
      searchRadiusMi = SNOWFALL_MAX_DISTANCE_MI;
    } else {
      isPartialFallback = true;
      const partial5 = evaluated.filter(c => c.station.distanceMi <= SNOWFALL_PRIMARY_DISTANCE_MI);
      if (partial5.length >= SNOWFALL_MIN_PRIMARY_OBSERVERS) {
        pool = partial5;
        searchRadiusMi = SNOWFALL_PRIMARY_DISTANCE_MI;
      } else {
        pool = evaluated.filter(c => c.station.distanceMi <= SNOWFALL_MAX_DISTANCE_MI);
        searchRadiusMi = SNOWFALL_MAX_DISTANCE_MI;
      }
    }
  }

  if (pool.length === 0) {
    const elapsedMs = now.getTime() - effectiveEndUtc.getTime();
    const status: SnowfallStatus =
      elapsedMs < SNOWFALL_WAITING_HOURS * 60 * 60 * 1000 ? "waiting" : "none_nearby";
    return {
      snowStationId: null,
      snowStationName: null,
      snowDistanceMi: null,
      snowfallIn: null,
      snowfallLowIn: null,
      snowfallHighIn: null,
      snowfallObserverCount: null,
      snowfallFlags: [],
      snowfallStatus: status,
      searchRadiusMi: null,
      droppedOutliers: [],
    };
  }

  let remaining = [...pool];
  let dropped: Candidate[] = [];

  if (remaining.length >= SNOWFALL_OUTLIER_MIN_CANDIDATES) {
    const med = medianValue(remaining.map(c => c.totalIn));
    const outliers = remaining.filter(c => c.totalIn < med / 2 || c.totalIn > med * 2);
    if (outliers.length > 0) {
      const maxDrops = Math.max(0, remaining.length - SNOWFALL_OUTLIER_MIN_REMAINING);
      let toDrop = outliers;
      if (outliers.length > maxDrops) {
        const extremeness = (c: Candidate): number => {
          if (med === 0) return c.totalIn;
          if (c.totalIn === 0) return Number.POSITIVE_INFINITY;
          return Math.max(c.totalIn / med, med / c.totalIn);
        };
        toDrop = [...outliers]
          .sort(
            (a, b) =>
              extremeness(b) - extremeness(a) ||
              Math.abs(b.totalIn - med) - Math.abs(a.totalIn - med) ||
              b.station.distanceMi - a.station.distanceMi ||
              b.station.sid.localeCompare(a.station.sid),
          )
          .slice(0, maxDrops);
      }
      const dropSet = new Set(toDrop);
      dropped = toDrop.sort(
        (a, b) => a.station.distanceMi - b.station.distanceMi || a.station.sid.localeCompare(b.station.sid),
      );
      remaining = remaining.filter(c => !dropSet.has(c));
    }
  }

  remaining.sort(
    (a, b) => a.station.distanceMi - b.station.distanceMi || a.station.sid.localeCompare(b.station.sid),
  );
  const nearest = remaining[0];
  const totals = remaining.map(c => c.totalIn);
  const lowIn = round1(Math.min(...totals));
  const highIn = round1(Math.max(...totals));
  const medianIn = round1(medianValue(totals));

  const snowfallFlags: string[] = [];
  if (isPartialFallback) {
    snowfallFlags.push("partial_reports");
  }
  const droppedOutliers: SnowfallDroppedOutlier[] = dropped.map(d => ({
    name: formatObserverName(d.station.name),
    totalIn: d.totalIn,
    distanceMi: round1(d.station.distanceMi),
  }));
  for (const d of droppedOutliers) {
    snowfallFlags.push(`dropped:${d.name} ${formatCleanNumber(d.totalIn)}"`);
  }

  const isTraceOnly = highIn === 0 && remaining.some(c => c.hasTrace);
  return {
    snowStationId: nearest.station.sid,
    snowStationName: nearest.station.name,
    snowDistanceMi: searchRadiusMi,
    snowfallIn: isTraceOnly ? 0 : medianIn,
    snowfallLowIn: isTraceOnly ? 0 : lowIn,
    snowfallHighIn: isTraceOnly ? 0 : highIn,
    snowfallObserverCount: remaining.length,
    snowfallFlags,
    snowfallStatus: isTraceOnly ? "trace" : "reported",
    searchRadiusMi,
    droppedOutliers,
  };
}

export async function readStormWeatherRows(
  companyId: string,
  eventId: string,
  connection: Connection = db,
): Promise<SnowStormWeatherDto[]> {
  const { rows } = await readStormWeatherWithStatus(companyId, eventId, connection);
  return rows;
}

export async function readStormWeatherWithStatus(
  companyId: string,
  eventId: string,
  connection: Connection = db,
): Promise<{
  rows: SnowStormWeatherDto[];
  weatherStatus: StormWeatherStatus;
  weatherStatusAt: string | null;
}> {
  const [rows, event] = await Promise.all([
    connection
      .select()
      .from(snowStormWeather)
      .where(and(eq(snowStormWeather.companyId, companyId), eq(snowStormWeather.snowEventId, eventId)))
      .orderBy(asc(snowStormWeather.customerId)),
    requireStorm(connection, companyId, eventId, false),
  ]);
  return {
    rows: rows.map(toStormWeatherDto),
    weatherStatus: (event.weatherStatus ?? "idle") as StormWeatherStatus,
    weatherStatusAt: event.weatherStatusAt ? event.weatherStatusAt.toISOString() : null,
  };
}

/**
 * Atomically transitions snow_events.weather_status -> 'running'.
 * Throws 409 "Weather is already being pulled" if already running.
 */
export async function claimStormWeatherRefresh(
  companyId: string,
  eventId: string,
  now = new Date(),
): Promise<{ weatherStatus: "running"; weatherStatusAt: string }> {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const event = await requireStorm(tx, companyId, eventId, false);
    if (event.weatherStatus === "running") {
      throw new SnowError(409, "Weather is already being pulled");
    }
    await tx
      .update(snowEvents)
      .set({ weatherStatus: "running", weatherStatusAt: now, updatedAt: now })
      .where(and(eq(snowEvents.companyId, companyId), eq(snowEvents.id, event.id)));
    return { weatherStatus: "running", weatherStatusAt: now.toISOString() };
  });
}

async function finishStormWeatherRefresh(
  companyId: string,
  eventId: string,
  status: "done" | "failed",
  now = new Date(),
): Promise<void> {
  await db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    await tx
      .update(snowEvents)
      .set({ weatherStatus: status, weatherStatusAt: now, updatedAt: now })
      .where(and(eq(snowEvents.companyId, companyId), eq(snowEvents.id, eventId)));
  });
}

/**
 * Claims 'running' (throwing 409 if already running unless ignoreIfRunning=true)
 * and kicks off refreshStormWeather in the background without awaiting it.
 */
export async function triggerStormWeatherRefreshInBackground(
  companyId: string,
  eventId: string,
  options: StormWeatherRefreshOptions & { ignoreIfRunning?: boolean } = {},
): Promise<{ started: boolean; weatherStatus: StormWeatherStatus; weatherStatusAt: string }> {
  const now = options.now ?? new Date();
  try {
    const claimed = await claimStormWeatherRefresh(companyId, eventId, now);
    void refreshStormWeather(companyId, eventId, { ...options, alreadyClaimed: true }).catch(err => {
      console.error(`[snowStormWeather] background refresh failed for storm ${eventId}:`, err);
    });
    return { started: true, ...claimed };
  } catch (err) {
    if (options.ignoreIfRunning && err instanceof SnowError && err.status === 409) {
      return { started: false, weatherStatus: "running", weatherStatusAt: now.toISOString() };
    }
    throw err;
  }
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, limit), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const idx = nextIndex++;
        if (idx >= items.length) break;
        results[idx] = await worker(items[idx], idx);
      }
    }),
  );
  return results;
}

/**
 * Refreshes NOAA weather & storm summaries for every customer with billing lines on the storm.
 * All outbound HTTP requests run OUTSIDE database transactions, memoized per run across up to
 * 4 concurrent property workers, with writes isolated per customer.
 */
export async function refreshStormWeather(
  companyId: string,
  eventId: string,
  options: StormWeatherRefreshOptions = {},
): Promise<SnowStormWeatherDto[]> {
  const now = options.now ?? new Date();
  const fetchImpl = options.fetchImpl ?? stormWeatherFetchOverride ?? fetch;
  const mapboxToken = options.mapboxToken ?? process.env.MAPBOX_PUBLIC_KEY;

  if (!options.alreadyClaimed) {
    await claimStormWeatherRefresh(companyId, eventId, now);
  }

  try {
    // Read inputs outside any long-lived transaction.
    const event = await requireStorm(db, companyId, eventId, false);
    const stormDate = companyToday(event.eventStartDateTime);

    const [lines, doneStops, teams, contractInputs, existingWeatherRows] = await Promise.all([
      db
        .select()
        .from(snowBillingLines)
        .where(and(eq(snowBillingLines.companyId, companyId), eq(snowBillingLines.snowEventId, event.id))),
      db
        .select()
        .from(snowRunStops)
        .where(and(
          eq(snowRunStops.companyId, companyId),
          eq(snowRunStops.snowEventId, event.id),
          eq(snowRunStops.status, "done"),
        )),
      event.seasonId
        ? db
          .select({ id: snowTeams.id, kind: snowTeams.kind })
          .from(snowTeams)
          .where(and(eq(snowTeams.companyId, companyId), eq(snowTeams.seasonId, event.seasonId)))
        : Promise.resolve([]),
      loadCustomerContractInputs(db, companyId, true),
      db
        .select()
        .from(snowStormWeather)
        .where(and(eq(snowStormWeather.companyId, companyId), eq(snowStormWeather.snowEventId, event.id))),
    ]);

    // SB4c: A property counts as serviced when it has at least one done stop, or a billing line of kind
    // 'service' or 'ice_melt'. Check-only properties are skipped entirely (no NOAA/ACIS calls), and stale
    // check-only weather rows are removed unless that customer's storm invoice is already issued.
    const doneStopCustomerIds = new Set(doneStops.map(s => s.customerId));
    const servicedCustomerIds = new Set<string>();
    for (const cid of doneStopCustomerIds) servicedCustomerIds.add(cid);
    for (const l of lines) {
      if (l.kind === "service" || l.kind === "ice_melt") servicedCustomerIds.add(l.customerId);
    }

    const staleCheckOnlyRows = existingWeatherRows.filter(r => !servicedCustomerIds.has(r.customerId));
    const keptCheckOnlyRows: SnowStormWeather[] = [];
    if (staleCheckOnlyRows.length > 0) {
      const issuedCheckOnlyCustomerIds = new Set<string>();
      const allLineIds = lines.map(l => l.id);
      if (allLineIds.length > 0) {
        const issuedRows = await db
          .select({ customerId: invoices.customerId })
          .from(invoiceLines)
          .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
          .where(and(
            eq(invoiceLines.companyId, companyId),
            eq(invoiceLines.sourceType, "snow_billing_line"),
            eq(invoiceLines.live, true),
            inArray(invoiceLines.sourceId, allLineIds),
            eq(invoices.companyId, companyId),
            eq(invoices.status, "issued"),
          ));
        for (const r of issuedRows) issuedCheckOnlyCustomerIds.add(r.customerId);
      }

      const toDeleteIds: string[] = [];
      for (const row of staleCheckOnlyRows) {
        if (issuedCheckOnlyCustomerIds.has(row.customerId)) {
          keptCheckOnlyRows.push(row);
        } else {
          toDeleteIds.push(row.id);
        }
      }
      if (toDeleteIds.length > 0) {
        await db.transaction(async tx => {
          await lockSnowCompany(tx, companyId);
          await tx
            .delete(snowStormWeather)
            .where(and(
              eq(snowStormWeather.companyId, companyId),
              eq(snowStormWeather.snowEventId, event.id),
              inArray(snowStormWeather.id, toDeleteIds),
            ));
        });
      }
    }

    const customerIds = [...new Set(lines.map(l => l.customerId))].filter(cid => servicedCustomerIds.has(cid));
    if (!customerIds.length) {
      await finishStormWeatherRefresh(companyId, eventId, "done", new Date());
      return keptCheckOnlyRows.map(toStormWeatherDto);
    }

    const [customerRows, workRows] = await Promise.all([
      db
        .select()
        .from(customers)
        .where(and(eq(customers.companyId, companyId), inArray(customers.id, customerIds)))
        .orderBy(asc(customers.name), asc(customers.id)),
      doneStops.length
        ? db
          .select()
          .from(snowStopWork)
          .where(and(eq(snowStopWork.companyId, companyId), inArray(snowStopWork.stopId, doneStops.map(s => s.id))))
        : Promise.resolve([]),
    ]);

    const teamKindById = new Map(teams.map(t => [t.id, t.kind]));
    const existingByCustomer = new Map(existingWeatherRows.map(r => [r.customerId, r]));
    const project = customerContractProjector(contractInputs, stormDate);
    const { startUtc, endUtc, effectiveEndUtc } = computeStormWeatherWindow(event);
    const observerDates = computeSnowfallObserverDates(event);

    // Per-refresh memoization maps (storing Promises prevents duplicate concurrent downloads)
    const stationsMemo = new Map<string, ReturnType<typeof nearestStations>>();
    const hourlyMemo = new Map<string, ReturnType<typeof hourlyObservations>>();

    const getMemoizedStations = (lat: number, lng: number) => {
      const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
      let pending = stationsMemo.get(key);
      if (!pending) {
        pending = nearestStations(lat, lng, {
          fetchImpl,
          now,
          timeoutMs: options.timeoutMs,
          cache: options.cache,
        });
        stationsMemo.set(key, pending);
      }
      return pending;
    };

    const getMemoizedHourly = (st: { id: string; lat: number; lng: number }) => {
      const key = `${st.id}|${startUtc.toISOString()}|${endUtc.toISOString()}`;
      let pending = hourlyMemo.get(key);
      if (!pending) {
        pending = hourlyObservations(st.id, startUtc, endUtc, {
          fetchImpl,
          now,
          timeoutMs: options.timeoutMs,
          lat: st.lat,
          lng: st.lng,
          cache: options.cache,
        });
        hourlyMemo.set(key, pending);
      }
      return pending;
    };

    // Phase 1: Resolve coordinates for every property on the storm (outside DB tx)
    type ResolvedCustomer =
      | { customer: (typeof customerRows)[number]; coords: { lat: number; lng: number }; locationError: null }
      | { customer: (typeof customerRows)[number]; coords: null; locationError: { errorCode: "no_location" | "weather_failed"; errorMessage: string } };

    const resolvedCustomers = await runWithConcurrency<
      (typeof customerRows)[number],
      ResolvedCustomer
    >(customerRows, STORM_WEATHER_CONCURRENCY, async customer => {
      try {
        const coords = await resolveCustomerWeatherLocation({
          customer,
          mapboxToken,
          fetchImpl,
          persistCoordinates: async ({ lat, lng }) => {
            await db
              .update(customers)
              .set({ locationLat: lat, locationLng: lng })
              .where(and(eq(customers.companyId, companyId), eq(customers.id, customer.id)));
          },
        });
        return { customer, coords, locationError: null };
      } catch (err) {
        const isNoLocation = err instanceof WeatherLocationError && err.status === 422;
        const errorCode = isNoLocation ? "no_location" : "weather_failed";
        const errorMessage = err instanceof Error ? err.message : "Could not locate property";
        return { customer, coords: null, locationError: { errorCode, errorMessage } };
      }
    });

    // Phase 2: One padded bounding-box ACIS MultiStnData call for the entire storm (§A)
    const locatedCoords = resolvedCustomers
      .filter((r): r is Extract<ResolvedCustomer, { locationError: null }> => r.coords !== null)
      .map(r => r.coords);

    let acisError: string | null = null;
    let stormSnowfallPromise: Promise<DailySnowfallStation[] | null> = Promise.resolve([]);
    if (locatedCoords.length > 0 && observerDates.length > 0) {
      let minLat = Infinity;
      let maxLat = -Infinity;
      let minLng = Infinity;
      let maxLng = -Infinity;
      for (const c of locatedCoords) {
        if (c.lat < minLat) minLat = c.lat;
        if (c.lat > maxLat) maxLat = c.lat;
        if (c.lng < minLng) minLng = c.lng;
        if (c.lng > maxLng) maxLng = c.lng;
      }
      const bbox: [number, number, number, number] = [
        Number((minLng - ACIS_BBOX_PAD_DEG).toFixed(4)),
        Number((minLat - ACIS_BBOX_PAD_DEG).toFixed(4)),
        Number((maxLng + ACIS_BBOX_PAD_DEG).toFixed(4)),
        Number((maxLat + ACIS_BBOX_PAD_DEG).toFixed(4)),
      ];
      const centerLat = (minLat + maxLat) / 2;
      const centerLng = (minLng + maxLng) / 2;
      stormSnowfallPromise = dailySnowfall(centerLat, centerLng, observerDates, {
        fetchImpl,
        now,
        timeoutMs: options.timeoutMs ?? ACIS_TIMEOUT_MS,
        bbox,
      }).catch(err => {
        acisError = err instanceof Error ? err.message : "ACIS snowfall lookup failed";
        return null;
      });
    }

    // Phase 3: Pull NOAA hourly observations per property (memoized per station, 4 concurrent)
    // and compute per-property snowfall ranges from the single ACIS response.
    const results = await runWithConcurrency(resolvedCustomers, STORM_WEATHER_CONCURRENCY, async entry => {
      const { customer, coords, locationError } = entry;
      const existing = existingByCustomer.get(customer.id);
      const customerStops = doneStops.filter(s => s.customerId === customer.id);

      // Build work summary from stop work rows + ice melt lbs
      const stopIds = new Set(customerStops.map(s => s.id));
      const customerWorkRows = workRows.filter(w => stopIds.has(w.stopId));
      const totalIceMeltLbs = customerStops.reduce((sum, s) => sum + (Number(s.iceMeltLbs) || 0), 0);
      const isSubTeam =
        customerStops.length > 0 &&
        customerStops.every(s => s.teamId != null && teamKindById.get(s.teamId) === "subcontractor");
      const work: StormSummaryWork = {
        isSubTeam,
        rows: customerWorkRows.map(w => ({
          method: w.method as StormWorkMethod,
          people: w.people,
          hours: Number(w.hours) || 0,
        })),
        iceMeltLbs: totalIceMeltLbs > 0 ? totalIceMeltLbs : null,
      };

      if (!coords || locationError) {
        const saved = await upsertStormWeatherRow(companyId, event.id, customer.id, existing, {
          lat: customer.locationLat ?? null,
          lng: customer.locationLng ?? null,
          obsStationId: null,
          obsStationName: null,
          obsDistanceMi: null,
          snowStationId: null,
          snowStationName: null,
          snowDistanceMi: null,
          snowfallIn: null,
          snowfallLowIn: null,
          snowfallHighIn: null,
          snowfallObserverCount: null,
          snowfallFlags: [],
          snowfallStatus: "none_nearby",
          snowStartedAt: null,
          snowEndedAt: null,
          lowTempF: null,
          peakGustMph: null,
          refreeze: null,
          facts: null,
          generatedSummaryText: null,
          errorCode: locationError?.errorCode ?? "no_location",
          errorMessage: locationError?.errorMessage ?? "Could not locate property",
          fetchedAt: now,
        });
        return toStormWeatherDto(saved);
      }

      // Pull NOAA hourly observations + await the shared storm ACIS result (outside DB tx)
      // ACIS failing never fails the property's hourly facts (§A).
      try {
        const [stations, stormSnowfallStations] = await Promise.all([
          getMemoizedStations(coords.lat, coords.lng),
          stormSnowfallPromise,
        ]);

        let chosenStation: { id: string; name: string; distanceMi: number } | null = null;
        let hourlySeries: NormalizedHourlyObservation[] = [];

        for (const st of stations) {
          try {
            const obs = await getMemoizedHourly(st);
            if (obs.length > 0) {
              chosenStation = { id: st.id, name: st.name, distanceMi: st.distanceMi };
              hourlySeries = obs;
              break;
            }
          } catch {
            // Try next nearest station
          }
        }

        if (!chosenStation) throw new Error("No official hourly observations available for this storm");
        const hourlyFacts = extractHourlyStormFacts(hourlySeries);

        const snowfall = stormSnowfallStations
          ? selectStormSnowfall(
              stormSnowfallStations.map(st => ({
                ...st,
                distanceMi: haversineMiles(coords.lat, coords.lng, st.lat, st.lng),
              })),
              observerDates,
              effectiveEndUtc,
              now,
            )
          : {
              snowStationId: null,
              snowStationName: null,
              snowDistanceMi: null,
              snowfallIn: null,
              snowfallLowIn: null,
              snowfallHighIn: null,
              snowfallObserverCount: null,
              snowfallFlags: acisError ? ["acis_failed"] : [],
              snowfallStatus: "none_nearby" as SnowfallStatus,
              searchRadiusMi: null,
              droppedOutliers: [],
            };

        const generated = buildStormSummary(
          {
            snowStartedAt: hourlyFacts.snowStartedAt,
            snowEndedAt: hourlyFacts.snowEndedAt,
            obsStationName: chosenStation.name,
            snowStationName: snowfall.snowStationName,
            snowDistanceMi: snowfall.snowDistanceMi,
            snowfallIn: snowfall.snowfallIn,
            snowfallLowIn: snowfall.snowfallLowIn,
            snowfallHighIn: snowfall.snowfallHighIn,
            snowfallObserverCount: snowfall.snowfallObserverCount,
            snowfallFlags: snowfall.snowfallFlags,
            snowfallStatus: snowfall.snowfallStatus,
            lowTempF: hourlyFacts.lowTempF,
            peakGustMph: hourlyFacts.peakGustMph,
            refreeze: hourlyFacts.refreeze,
            hasRain: hourlyFacts.hasRain,
            hasSnow: hourlyFacts.hasSnow,
            rainBeforeSnow: hourlyFacts.rainBeforeSnow,
          },
          work,
        );

        const saved = await upsertStormWeatherRow(companyId, event.id, customer.id, existing, {
          lat: coords.lat,
          lng: coords.lng,
          obsStationId: chosenStation.id,
          obsStationName: chosenStation.name,
          obsDistanceMi: Math.round(chosenStation.distanceMi * 10) / 10,
          snowStationId: snowfall.snowStationId,
          snowStationName: snowfall.snowStationName,
          snowDistanceMi: snowfall.snowDistanceMi,
          snowfallIn: snowfall.snowfallIn,
          snowfallLowIn: snowfall.snowfallLowIn,
          snowfallHighIn: snowfall.snowfallHighIn,
          snowfallObserverCount: snowfall.snowfallObserverCount,
          snowfallFlags: snowfall.snowfallFlags,
          snowfallStatus: snowfall.snowfallStatus,
          snowStartedAt: hourlyFacts.snowStartedAt,
          snowEndedAt: hourlyFacts.snowEndedAt,
          lowTempF: hourlyFacts.lowTempF,
          peakGustMph: hourlyFacts.peakGustMph,
          refreeze: hourlyFacts.refreeze,
          facts: hourlySeries as unknown as Array<Record<string, unknown>>,
          generatedSummaryText: generated,
          errorCode: null,
          errorMessage: acisError,
          fetchedAt: now,
        });
        return toStormWeatherDto(saved);
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : "NOAA weather fetch failed";
        const saved = await upsertStormWeatherRow(companyId, event.id, customer.id, existing, {
          lat: coords.lat,
          lng: coords.lng,
          obsStationId: existing?.obsStationId ?? null,
          obsStationName: existing?.obsStationName ?? null,
          obsDistanceMi: existing?.obsDistanceMi ?? null,
          snowStationId: existing?.snowStationId ?? null,
          snowStationName: existing?.snowStationName ?? null,
          snowDistanceMi: existing?.snowDistanceMi ?? null,
          snowfallIn: existing?.snowfallIn ?? null,
          snowfallLowIn: existing?.snowfallLowIn ?? null,
          snowfallHighIn: existing?.snowfallHighIn ?? null,
          snowfallObserverCount: existing?.snowfallObserverCount ?? null,
          snowfallFlags: Array.isArray(existing?.snowfallFlags) ? existing.snowfallFlags : [],
          snowfallStatus: existing?.snowfallStatus ?? "none_nearby",
          snowStartedAt: existing?.snowStartedAt ?? null,
          snowEndedAt: existing?.snowEndedAt ?? null,
          lowTempF: existing?.lowTempF ?? null,
          peakGustMph: existing?.peakGustMph ?? null,
          refreeze: existing?.refreeze ?? null,
          facts: existing?.facts ?? null,
          generatedSummaryText: existing?.generatedSummaryText ?? null,
          errorCode: "weather_failed",
          errorMessage,
          fetchedAt: now,
        });
        return toStormWeatherDto(saved);
      }
    });

    const allFailed = results.length > 0 && results.every(r => r.errorCode != null);
    await finishStormWeatherRefresh(companyId, eventId, allFailed ? "failed" : "done", new Date());
    return results;
  } catch (err) {
    await finishStormWeatherRefresh(companyId, eventId, "failed", new Date()).catch(() => {});
    throw err;
  }
}

async function upsertStormWeatherRow(
  companyId: string,
  snowEventId: string,
  customerId: string,
  existing: SnowStormWeather | undefined,
  data: {
    lat: number | null;
    lng: number | null;
    obsStationId: string | null;
    obsStationName: string | null;
    obsDistanceMi: number | null;
    snowStationId: string | null;
    snowStationName: string | null;
    snowDistanceMi: number | null;
    snowfallIn: number | null;
    snowfallLowIn: number | null;
    snowfallHighIn: number | null;
    snowfallObserverCount: number | null;
    snowfallFlags: string[];
    snowfallStatus: SnowfallStatus;
    snowStartedAt: Date | null;
    snowEndedAt: Date | null;
    lowTempF: number | null;
    peakGustMph: number | null;
    refreeze: boolean | null;
    facts: Array<Record<string, unknown>> | null;
    generatedSummaryText: string | null;
    errorCode: "no_location" | "weather_failed" | null;
    errorMessage: string | null;
    fetchedAt: Date;
  },
): Promise<SnowStormWeather> {
  // Re-read under the snow locks after HTTP completes: never overwrite a concurrent office edit.
  return db.transaction(async tx => {
  await lockSnowCompany(tx, companyId);
  await requireStorm(tx, companyId, snowEventId, false);
  [existing] = await tx.select().from(snowStormWeather).where(and(
    eq(snowStormWeather.companyId, companyId), eq(snowStormWeather.snowEventId, snowEventId),
    eq(snowStormWeather.customerId, customerId))).for("update");
  const preserveEdited = !!existing?.summaryEdited;
  const nextSummaryText = preserveEdited
    ? existing!.summaryText
    : (data.generatedSummaryText ?? existing?.summaryText ?? null);
  const weatherUpdatedAfterEdit =
    preserveEdited &&
    data.generatedSummaryText != null &&
    data.generatedSummaryText !== existing?.summaryText;

  const [saved] = await tx
    .insert(snowStormWeather)
    .values({
      companyId,
      snowEventId,
      customerId,
      lat: data.lat,
      lng: data.lng,
      obsStationId: data.obsStationId,
      obsStationName: data.obsStationName,
      obsDistanceMi: data.obsDistanceMi,
      snowStationId: data.snowStationId,
      snowStationName: data.snowStationName,
      snowDistanceMi: data.snowDistanceMi,
      snowfallIn: data.snowfallIn,
      snowfallLowIn: data.snowfallLowIn,
      snowfallHighIn: data.snowfallHighIn,
      snowfallObserverCount: data.snowfallObserverCount,
      snowfallFlags: data.snowfallFlags,
      snowfallStatus: data.snowfallStatus,
      snowStartedAt: data.snowStartedAt,
      snowEndedAt: data.snowEndedAt,
      lowTempF: data.lowTempF,
      peakGustMph: data.peakGustMph,
      refreeze: data.refreeze,
      facts: data.facts,
      summaryText: nextSummaryText,
      generatedSummaryText: data.generatedSummaryText,
      summaryEdited: preserveEdited,
      weatherUpdatedAfterEdit,
      errorCode: data.errorCode,
      errorMessage: data.errorMessage,
      fetchedAt: data.fetchedAt,
      updatedAt: data.fetchedAt,
    })
    .onConflictDoUpdate({
      target: [snowStormWeather.snowEventId, snowStormWeather.customerId],
      set: {
        lat: data.lat,
        lng: data.lng,
        obsStationId: data.obsStationId,
        obsStationName: data.obsStationName,
        obsDistanceMi: data.obsDistanceMi,
        snowStationId: data.snowStationId,
        snowStationName: data.snowStationName,
        snowDistanceMi: data.snowDistanceMi,
        snowfallIn: data.snowfallIn,
        snowfallLowIn: data.snowfallLowIn,
        snowfallHighIn: data.snowfallHighIn,
        snowfallObserverCount: data.snowfallObserverCount,
        snowfallFlags: data.snowfallFlags,
        snowfallStatus: data.snowfallStatus,
        snowStartedAt: data.snowStartedAt,
        snowEndedAt: data.snowEndedAt,
        lowTempF: data.lowTempF,
        peakGustMph: data.peakGustMph,
        refreeze: data.refreeze,
        facts: data.facts,
        summaryText: nextSummaryText,
        generatedSummaryText: data.generatedSummaryText,
        summaryEdited: preserveEdited,
        weatherUpdatedAfterEdit,
        errorCode: data.errorCode,
        errorMessage: data.errorMessage,
        fetchedAt: data.fetchedAt,
        updatedAt: data.fetchedAt,
      },
    })
    .returning();

  return saved;
  });
}

/**
 * SB4d: Rebuilds a single serviced customer's Storm summary inside the caller's transaction
 * using the saved weather facts in snow_storm_weather plus the customer's updated work records.
 * Never makes a NOAA/ACIS network call. If the summary was hand-edited, stores the newly
 * generated text in pending_summary_text instead of overwriting summary_text.
 */
export async function regenerateCustomerStormSummaryTx(
  tx: AppTransaction,
  companyId: string,
  eventId: string,
  customerId: string,
  now: Date = new Date(),
): Promise<SnowStormWeather | null> {
  const scope = and(
    eq(snowStormWeather.companyId, companyId),
    eq(snowStormWeather.snowEventId, eventId),
    eq(snowStormWeather.customerId, customerId),
  );
  const [existing] = await tx.select().from(snowStormWeather).where(scope).for("update");
  if (!existing) return null;

  const doneStops = await tx
    .select()
    .from(snowRunStops)
    .where(and(
      eq(snowRunStops.companyId, companyId),
      eq(snowRunStops.snowEventId, eventId),
      eq(snowRunStops.customerId, customerId),
      eq(snowRunStops.status, "done"),
    ));

  const stopIds = doneStops.map(s => s.id);
  const workRows = stopIds.length > 0
    ? await tx
      .select()
      .from(snowStopWork)
      .where(and(
        eq(snowStopWork.companyId, companyId),
        inArray(snowStopWork.stopId, stopIds),
      ))
    : [];

  const teamIds = [...new Set(doneStops.map(s => s.teamId).filter((id): id is string => Boolean(id)))];
  const teamRows = teamIds.length > 0
    ? await tx
      .select({ id: snowTeams.id, kind: snowTeams.kind })
      .from(snowTeams)
      .where(and(eq(snowTeams.companyId, companyId), inArray(snowTeams.id, teamIds)))
    : [];
  const teamKindById = new Map(teamRows.map(t => [t.id, t.kind]));

  const totalIceMeltLbs = doneStops.reduce((sum, s) => sum + (Number(s.iceMeltLbs) || 0), 0);
  const isSubTeam =
    doneStops.length > 0 &&
    doneStops.every(s => s.teamId != null && teamKindById.get(s.teamId) === "subcontractor");
  const work: StormSummaryWork = {
    isSubTeam,
    rows: workRows.map(w => ({
      method: w.method as StormWorkMethod,
      people: w.people,
      hours: Number(w.hours) || 0,
    })),
    iceMeltLbs: totalIceMeltLbs > 0 ? totalIceMeltLbs : null,
  };

  const hourlyFromFacts =
    Array.isArray(existing.facts) && existing.facts.length > 0
      ? extractHourlyStormFacts(existing.facts as unknown as NormalizedHourlyObservation[])
      : null;

  const regenerated = buildStormSummary(
    {
      snowStartedAt: existing.snowStartedAt ?? hourlyFromFacts?.snowStartedAt ?? null,
      snowEndedAt: existing.snowEndedAt ?? hourlyFromFacts?.snowEndedAt ?? null,
      obsStationName: existing.obsStationName ?? null,
      snowStationName: existing.snowStationName ?? null,
      snowDistanceMi: existing.snowDistanceMi ?? null,
      snowfallIn: existing.snowfallIn ?? null,
      snowfallLowIn: existing.snowfallLowIn ?? null,
      snowfallHighIn: existing.snowfallHighIn ?? null,
      snowfallObserverCount: existing.snowfallObserverCount ?? null,
      snowfallFlags: Array.isArray(existing.snowfallFlags) ? existing.snowfallFlags : [],
      snowfallStatus: existing.snowfallStatus,
      lowTempF: existing.lowTempF ?? hourlyFromFacts?.lowTempF ?? null,
      peakGustMph: existing.peakGustMph ?? hourlyFromFacts?.peakGustMph ?? null,
      refreeze: existing.refreeze ?? hourlyFromFacts?.refreeze ?? null,
      hasRain: hourlyFromFacts?.hasRain,
      hasSnow: hourlyFromFacts?.hasSnow,
      rainBeforeSnow: hourlyFromFacts?.rainBeforeSnow,
    },
    work,
  );

  if (existing.summaryEdited) {
    const [updated] = await tx
      .update(snowStormWeather)
      .set({
        generatedSummaryText: regenerated,
        pendingSummaryText: regenerated !== existing.summaryText ? regenerated : null,
        updatedAt: now,
      })
      .where(scope)
      .returning();
    return updated;
  }

  const [updated] = await tx
    .update(snowStormWeather)
    .set({
      summaryText: regenerated,
      generatedSummaryText: regenerated,
      pendingSummaryText: null,
      updatedAt: now,
    })
    .where(scope)
    .returning();
  return updated;
}

/**
 * Updates a customer's Storm summary text on Review (or resets it to the latest generated text)
 * and syncs that customer's live DRAFT SN invoice memo for this storm (never touching issued invoices).
 */
export async function patchStormWeatherSummary(
  companyId: string,
  eventId: string,
  customerId: string,
  input: {
    summaryText?: string;
    resetToGenerated?: boolean;
    acceptPendingSummary?: boolean;
    dismissPendingSummary?: boolean;
  },
  actorId?: string,
): Promise<SnowStormWeatherDto> {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    await requireStorm(tx, companyId, eventId, false);

    const [customer] = await tx
      .select({ id: customers.id })
      .from(customers)
      .where(and(eq(customers.companyId, companyId), eq(customers.id, customerId)));
    if (!customer) throw new SnowError(404, "Property not found in this company");

    const scope = and(
      eq(snowStormWeather.companyId, companyId),
      eq(snowStormWeather.snowEventId, eventId),
      eq(snowStormWeather.customerId, customerId),
    );
    const [existing] = await tx.select().from(snowStormWeather).where(scope).for("update");
    const now = new Date();

    let saved: SnowStormWeather;
    if (input.acceptPendingSummary) {
      if (!existing) throw new SnowError(404, "Storm weather summary not found");
      const nextText = existing.pendingSummaryText ?? existing.generatedSummaryText ?? existing.summaryText;
      const [updated] = await tx
        .update(snowStormWeather)
        .set({
          summaryText: nextText,
          summaryEdited: false,
          weatherUpdatedAfterEdit: false,
          pendingSummaryText: null,
          updatedAt: now,
        })
        .where(scope)
        .returning();
      saved = updated;
    } else if (input.dismissPendingSummary) {
      if (!existing) throw new SnowError(404, "Storm weather summary not found");
      const [updated] = await tx
        .update(snowStormWeather)
        .set({
          pendingSummaryText: null,
          updatedAt: now,
        })
        .where(scope)
        .returning();
      saved = updated;
    } else if (input.resetToGenerated) {
      if (!existing) throw new SnowError(404, "Storm weather summary not found");
      const [updated] = await tx
        .update(snowStormWeather)
        .set({
          summaryText: existing.generatedSummaryText,
          summaryEdited: false,
          weatherUpdatedAfterEdit: false,
          pendingSummaryText: null,
          updatedAt: now,
        })
        .where(scope)
        .returning();
      saved = updated;
    } else {
      const nextText = input.summaryText ?? "";
      if (existing) {
        const [updated] = await tx
          .update(snowStormWeather)
          .set({
            summaryText: nextText,
            summaryEdited: true,
            weatherUpdatedAfterEdit: false,
            pendingSummaryText: null,
            updatedAt: now,
          })
          .where(scope)
          .returning();
        saved = updated;
      } else {
        const [inserted] = await tx
          .insert(snowStormWeather)
          .values({
            companyId,
            snowEventId: eventId,
            customerId,
            snowfallStatus: "none_nearby",
            summaryText: nextText,
            generatedSummaryText: null,
            summaryEdited: true,
            weatherUpdatedAfterEdit: false,
            pendingSummaryText: null,
            fetchedAt: now,
            updatedAt: now,
          })
          .returning();
        saved = inserted;
      }
    }

    // Sync live DRAFT SN invoices for this customer from this storm; never touch issued invoices.
    const customerLines = await tx
      .select({ id: snowBillingLines.id })
      .from(snowBillingLines)
      .where(and(
        eq(snowBillingLines.companyId, companyId),
        eq(snowBillingLines.snowEventId, eventId),
        eq(snowBillingLines.customerId, customerId),
      ));

    if (customerLines.length > 0) {
      const linked = await tx
        .select({ invoiceId: invoiceLines.invoiceId })
        .from(invoiceLines)
        .where(and(
          eq(invoiceLines.companyId, companyId),
          eq(invoiceLines.sourceType, "snow_billing_line"),
          eq(invoiceLines.live, true),
          inArray(invoiceLines.sourceId, customerLines.map(l => l.id)),
        ));
      const invoiceIds = [...new Set(linked.map(l => l.invoiceId))];
      for (const id of invoiceIds.sort()) {
        const [draft] = await tx.select().from(invoices).where(and(
          eq(invoices.id, id), eq(invoices.companyId, companyId),
          eq(invoices.customerId, customerId))).for("update");
        if (draft?.status !== "draft" || draft.invoicePrefix !== "SN") continue;
        // SG3: the storm guide sentence already on the draft stays after the new summary.
        const at = draft.memo?.lastIndexOf(SNOW_GUIDE_SENTENCE_START) ?? -1;
        const memo = at < 0 ? saved.summaryText : [saved.summaryText, draft.memo!.slice(at)].filter(Boolean).join("\n\n");
        await mutateDraft(companyId, id, async ({ tx: invoiceTx }) => {
          await invoiceTx.update(invoices).set({ memo, updatedAt: now })
            .where(eq(invoices.id, id));
        }, tx);
      }
    }

    return toStormWeatherDto(saved);
  });
}
