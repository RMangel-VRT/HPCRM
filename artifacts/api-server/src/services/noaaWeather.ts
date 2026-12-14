import { and, eq } from "drizzle-orm";
import { weatherStationCache } from "@workspace/db";
import { db } from "../db";

export const NOAA_USER_AGENT = "HighPlainsCRM (info@highplainsprop.com)";
export const NOAA_ACCEPT_HEADER = "application/geo+json";
export const NOAA_TIMEOUT_MS = 10_000;
export const STATION_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const NWS_RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface NoaaStation {
  id: string;
  name: string;
  lat: number;
  lng: number;
  distanceMi: number;
}

export interface NormalizedHourlyObservation {
  at: string; // UTC ISO string
  tempF: number | null;
  windMph: number | null;
  windGustMph: number | null;
  windDirDeg: number | null;
  humidityPct: number | null;
  conditions: string | null;
  snowing: boolean;
}

export interface DailySnowfallValue {
  valueIn: number;
  trace: boolean;
  accumulated: boolean;
}

export interface DailySnowfallStation {
  name: string;
  sid: string;
  lat: number;
  lng: number;
  distanceMi: number;
  values: Record<string, DailySnowfallValue>;
}

export interface NoaaFetchOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: Date;
}

export interface StationCacheStore {
  get(lat4: string, lng4: string): Promise<{ stations: NoaaStation[]; fetchedAt: Date } | null>;
  set(lat4: string, lng4: string, stations: NoaaStation[], fetchedAt: Date): Promise<void>;
}

const defaultStationCacheStore: StationCacheStore = {
  async get(lat4, lng4) {
    const [row] = await db
      .select()
      .from(weatherStationCache)
      .where(and(eq(weatherStationCache.lat4, lat4), eq(weatherStationCache.lng4, lng4)));
    if (!row) return null;
    return {
      stations: Array.isArray(row.stations) ? row.stations : [],
      fetchedAt: row.fetchedAt,
    };
  },
  async set(lat4, lng4, stations, fetchedAt) {
    await db
      .insert(weatherStationCache)
      .values({ lat4, lng4, stations, fetchedAt })
      .onConflictDoUpdate({
        target: [weatherStationCache.lat4, weatherStationCache.lng4],
        set: { stations, fetchedAt },
      });
  },
};

export function haversineMiles(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 3958.7613; // Earth radius in statute miles
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * Fetch helper with NOAA User-Agent + Accept headers, 10s timeout, and one retry on 5xx.
 */
async function noaaFetch(
  url: string,
  init: RequestInit = {},
  options: NoaaFetchOptions = {},
): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? NOAA_TIMEOUT_MS;
  const headers = new Headers(init.headers);
  if (!headers.has("User-Agent")) headers.set("User-Agent", NOAA_USER_AGENT);
  if (!headers.has("Accept")) headers.set("Accept", NOAA_ACCEPT_HEADER);

  let lastResponse: Response | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        ...init,
    headers,
        signal: controller.signal,
      });
      if (response.status >= 500 && response.status < 600 && attempt === 0) {
        lastResponse = response;
        continue;
      }
      // Keep the timeout active through the response body, not just the headers.
      const body = await response.arrayBuffer();
      return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
    } finally {
      clearTimeout(timer);
    }
  }
  return lastResponse!;
}

/**
 * Returns the closest 5 official NWS observation stations for (lat, lng),
 * cached per 4-decimal coordinate for 30 days in weather_station_cache.
 */
export async function nearestStations(
  lat: number,
  lng: number,
  options: NoaaFetchOptions & { cache?: StationCacheStore | null } = {},
): Promise<NoaaStation[]> {
  const now = options.now ?? new Date();
  const lat4 = lat.toFixed(4);
  const lng4 = lng.toFixed(4);
  const cache = options.cache === undefined ? defaultStationCacheStore : options.cache;

  if (cache) {
    try {
      const cached = await cache.get(lat4, lng4);
      if (cached && now.getTime() - cached.fetchedAt.getTime() < STATION_CACHE_TTL_MS && cached.stations.length > 0) {
        return cached.stations;
      }
    } catch {
      // Cache read failure must not block live lookup.
    }
  }

  const pointsUrl = `https://api.weather.gov/points/${lat4},${lng4}`;
  const pointsRes = await noaaFetch(pointsUrl, { method: "GET" }, options);
  if (!pointsRes.ok) {
    throw new Error(`NWS points lookup failed (${pointsRes.status})`);
  }
  const pointsData = (await pointsRes.json()) as {
    properties?: { observationStations?: string };
  };
  const stationsUrl = pointsData.properties?.observationStations;
  if (!stationsUrl) {
    throw new Error("NWS points response missing observationStations URL");
  }

  const stationsRes = await noaaFetch(stationsUrl, { method: "GET" }, options);
  if (!stationsRes.ok) {
    throw new Error(`NWS observationStations lookup failed (${stationsRes.status})`);
  }
  const stationsData = (await stationsRes.json()) as {
    features?: Array<{
      geometry?: { coordinates?: [number, number] };
      properties?: { stationIdentifier?: string; name?: string };
    }>;
  };

  const parsed: NoaaStation[] = [];
  for (const feature of stationsData.features ?? []) {
    const id = feature.properties?.stationIdentifier?.trim();
    const name = feature.properties?.name?.trim();
    const coords = feature.geometry?.coordinates;
    if (!id || !name || !Array.isArray(coords) || coords.length < 2) continue;
    const stLng = Number(coords[0]);
    const stLat = Number(coords[1]);
    if (!Number.isFinite(stLat) || !Number.isFinite(stLng)) continue;
    parsed.push({
      id,
      name,
      lat: stLat,
      lng: stLng,
      distanceMi: haversineMiles(lat, lng, stLat, stLng),
    });
  }

  parsed.sort((a, b) => a.distanceMi - b.distanceMi || a.id.localeCompare(b.id));
  const closest5 = parsed.slice(0, 5);

  if (cache && closest5.length > 0) {
    try {
      await cache.set(lat4, lng4, closest5, now);
    } catch {
      // Cache write failure must not fail the caller.
    }
  }

  return closest5;
}

// -------------------- Unit conversion & weather decoding --------------------

interface NwsQuantity {
  value?: number | null;
  unitCode?: string | null;
}

export function convertNwsTempToF(q: NwsQuantity | null | undefined): number | null {
  if (!q || q.value == null || !Number.isFinite(q.value)) return null;
  const unit = (q.unitCode ?? "").toLowerCase();
  if (unit.includes("degf") || unit.includes("fahrenheit")) return round1(q.value);
  if (unit.includes("kelvin") || unit.endsWith(":k")) return round1((q.value - 273.15) * 9 / 5 + 32);
  if (unit.includes("degc")) return round1((q.value * 9) / 5 + 32);
  return null;
}

export function convertNwsSpeedToMph(q: NwsQuantity | null | undefined): number | null {
  if (!q || q.value == null || !Number.isFinite(q.value)) return null;
  const unit = (q.unitCode ?? "").toLowerCase();
  if (unit.includes("mi_h") || unit.includes("mph")) return round1(q.value);
  if (unit.includes("m_s") || unit.includes("m/s")) return round1(q.value * 2.236936);
  if (unit.includes("kt") || unit.includes("kn")) return round1(q.value * 1.150779);
  if (unit.includes("km_h")) return round1(q.value * 0.621371);
  return null;
}

interface NwsPresentWeather {
  intensity?: string | null;
  modifier?: string | null;
  weather?: string | null;
  rawString?: string | null;
}

const SNOW_TEXT_RE = /\bsnow\b|snow\s+shower|blowing\s+snow|drifting\s+snow|blizzard|flurr/i;
const SNOW_PW_VALUES = new Set(["snow", "snow_grains", "snow_pellets", "snow_showers", "blowing_snow"]);

function isSnowingFromNws(textDescription: string | null | undefined, presentWeather?: NwsPresentWeather[] | null): boolean {
  if (textDescription && SNOW_TEXT_RE.test(textDescription)) return true;
  if (Array.isArray(presentWeather)) {
    for (const pw of presentWeather) {
      if (pw.weather && SNOW_PW_VALUES.has(pw.weather.toLowerCase())) return true;
      if (pw.rawString && /(?:^|[-+])(?:BL|DR|SH)?(?:SN|SG)\b/i.test(pw.rawString)) return true;
    }
  }
  return false;
}

function describeNwsPresentWeather(presentWeather?: NwsPresentWeather[] | null): string | null {
  if (!Array.isArray(presentWeather) || !presentWeather.length) return null;
  const parts = presentWeather
    .map(pw => [pw.intensity, pw.modifier, pw.weather].filter(Boolean).join(" ").replace(/_/g, " ").trim())
    .filter(Boolean);
  if (!parts.length) return null;
  const joined = parts.join(", ");
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}

function normalizeNwsFeature(feature: {
  properties?: {
    timestamp?: string;
    temperature?: NwsQuantity | null;
    windSpeed?: NwsQuantity | null;
    windGust?: NwsQuantity | null;
    windDirection?: NwsQuantity | null;
    relativeHumidity?: NwsQuantity | null;
    textDescription?: string | null;
    presentWeather?: NwsPresentWeather[] | null;
  };
}): NormalizedHourlyObservation | null {
  const p = feature.properties;
  if (!p?.timestamp) return null;
  const d = new Date(p.timestamp);
  if (Number.isNaN(d.getTime())) return null;

  const text = p.textDescription?.trim() || null;
  const conditions = text || describeNwsPresentWeather(p.presentWeather);
  const windDirDeg =
    p.windDirection?.value != null && Number.isFinite(p.windDirection.value)
      ? Math.round(p.windDirection.value)
      : null;
  const humidityPct =
    p.relativeHumidity?.value != null && Number.isFinite(p.relativeHumidity.value)
      ? round1(p.relativeHumidity.value)
      : null;

  return {
    at: d.toISOString(),
    tempF: convertNwsTempToF(p.temperature),
    windMph: convertNwsSpeedToMph(p.windSpeed),
    windGustMph: convertNwsSpeedToMph(p.windGust),
    windDirDeg,
    humidityPct,
    conditions,
    snowing: isSnowingFromNws(text, p.presentWeather),
  };
}

// -------------------- NCEI global-hourly (ISD) parsing --------------------

const BAD_ISD_QUALITY = new Set(["2", "3", "6", "7"]);

function isAcceptableQuality(q: string | undefined): boolean {
  return !q || !BAD_ISD_QUALITY.has(q.trim());
}

/** Parse ISD signed tenths-of-°C field like "+0012,1" or "-0094,5". Missing is 9999. */
export function parseIsdTempC(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const [valStr, q] = raw.split(",");
  if (!isAcceptableQuality(q)) return null;
  const n = Number(valStr);
  if (!Number.isFinite(n) || Math.abs(n) === 9999) return null;
  return n / 10;
}

/** Derive relative humidity (%) from temperature (°C) and dew point (°C) via Magnus formula. */
export function deriveRelativeHumidityPct(tempC: number | null, dewC: number | null): number | null {
  if (tempC == null || dewC == null) return null;
  const sat = Math.exp((17.625 * tempC) / (243.04 + tempC));
  const act = Math.exp((17.625 * dewC) / (243.04 + dewC));
  const rh = Math.max(0, Math.min(100, (100 * act) / sat));
  return round1(rh);
}

/** Parse ISD WND field: "dir,dirQ,type,speedTenthsMs,speedQ" e.g. "310,1,N,0051,1". */
export function parseIsdWind(raw: string | null | undefined): { windDirDeg: number | null; windMph: number | null } {
  if (!raw) return { windDirDeg: null, windMph: null };
  const parts = raw.split(",");
  if (parts.length < 5) return { windDirDeg: null, windMph: null };
  const [dirStr, dirQ, typeCode, speedStr, speedQ] = parts;

  let windDirDeg: number | null = null;
  const dirNum = Number(dirStr);
  if (Number.isFinite(dirNum) && dirNum !== 999 && isAcceptableQuality(dirQ)) {
    windDirDeg = Math.round(dirNum);
  }

  let windMph: number | null = null;
  const speedNum = Number(speedStr);
  if (typeCode === "C" && speedNum === 0 && isAcceptableQuality(speedQ)) {
    windMph = 0;
  } else if (Number.isFinite(speedNum) && speedNum !== 9999 && isAcceptableQuality(speedQ)) {
    windMph = round1((speedNum / 10) * 2.236936);
  }

  return { windDirDeg, windMph };
}

/** Parse ISD OC1 gust field: "gustTenthsMs,q" e.g. "0113,1". */
export function parseIsdGustMph(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const [valStr, q] = raw.split(",");
  if (!isAcceptableQuality(q)) return null;
  const n = Number(valStr);
  if (!Number.isFinite(n) || n === 9999) return null;
  return round1((n / 10) * 2.236936);
}

/** Decode WMO present weather code from ISD MW1 (manual) or AW1 (automated). */
export function decodeIsdPresentWeather(
  mw1: string | null | undefined,
  aw1: string | null | undefined,
): { conditions: string | null; snowing: boolean } {
  const parseCode = (raw: string | null | undefined): number | null => {
    if (!raw) return null;
    const [codeStr, q] = raw.split(",");
    if (!isAcceptableQuality(q)) return null;
    const n = Number(codeStr);
    return Number.isFinite(n) && n >= 0 && n <= 99 ? n : null;
  };

  const mw = parseCode(mw1);
  if (mw !== null) {
    if (mw === 36 || mw === 37) return { conditions: "Drifting snow", snowing: true };
    if (mw === 38 || mw === 39) return { conditions: "Blowing snow", snowing: true };
    if (mw === 22) return { conditions: "Snow during the preceding hour", snowing: false };
    if (mw >= 70 && mw <= 78) return { conditions: "Snow", snowing: true };
    if (mw === 26) return { conditions: "Snow showers during the preceding hour", snowing: false };
    if (mw >= 83 && mw <= 86) return { conditions: "Snow showers", snowing: true };
    if (mw === 68 || mw === 69) return { conditions: "Rain and snow", snowing: true };
    if (mw === 0) return { conditions: "Clear", snowing: false };
    if (mw >= 1 && mw <= 3) return { conditions: "Partly cloudy", snowing: false };
    if (mw >= 4 && mw <= 5) return { conditions: "Haze", snowing: false };
    if (mw === 10) return { conditions: "Mist", snowing: false };
    if (mw >= 40 && mw <= 49) return { conditions: "Fog", snowing: false };
    if (mw >= 50 && mw <= 59) return { conditions: "Drizzle", snowing: false };
    if (mw >= 60 && mw <= 67) return { conditions: "Rain", snowing: false };
    if (mw >= 80 && mw <= 82) return { conditions: "Rain showers", snowing: false };
    if (mw >= 95 && mw <= 99) return { conditions: "Thunderstorm", snowing: false };
    return { conditions: "Cloudy", snowing: false };
  }

  const aw = parseCode(aw1);
  if (aw !== null) {
    if (aw === 24) return { conditions: "Snow during the preceding hour", snowing: false };
    if (aw >= 70 && aw <= 78) return { conditions: "Snow", snowing: true };
    if (aw >= 85 && aw <= 87) return { conditions: "Snow showers", snowing: true };
    if (aw === 0) return { conditions: "Clear", snowing: false };
    if (aw >= 1 && aw <= 3) return { conditions: "Partly cloudy", snowing: false };
    if (aw === 4 || aw === 5) return { conditions: "Haze", snowing: false };
    if (aw === 10) return { conditions: "Mist", snowing: false };
    if (aw >= 30 && aw <= 35) return { conditions: "Fog", snowing: false };
    if (aw >= 50 && aw <= 58) return { conditions: "Drizzle", snowing: false };
    if (aw >= 60 && aw <= 68) return { conditions: "Rain", snowing: false };
    if (aw >= 80 && aw <= 84) return { conditions: "Rain showers", snowing: false };
    if (aw >= 90 && aw <= 96) return { conditions: "Thunderstorm", snowing: false };
    return { conditions: "Cloudy", snowing: false };
  }

  return { conditions: null, snowing: false };
}

interface NceiRow {
  DATE?: string;
  STATION?: string;
  CALL_SIGN?: string;
  TMP?: string;
  DEW?: string;
  RH?: string;
  WND?: string;
  OC1?: string;
  MW1?: string;
  AW1?: string;
}

function normalizeNceiRow(row: NceiRow): NormalizedHourlyObservation | null {
  if (!row.DATE) return null;
  const isoInput = /(?:Z|[+-]\d{2}:?\d{2})$/.test(row.DATE) ? row.DATE : `${row.DATE}Z`;
  const d = new Date(isoInput);
  if (Number.isNaN(d.getTime())) return null;

  const tempC = parseIsdTempC(row.TMP);
  const dewC = parseIsdTempC(row.DEW);
  const tempF = tempC != null ? round1((tempC * 9) / 5 + 32) : null;

  let humidityPct: number | null = null;
  if (row.RH) {
    const [rhVal, rhQ] = row.RH.split(",");
    const n = Number(rhVal);
    if (Number.isFinite(n) && n >= 0 && n <= 100 && isAcceptableQuality(rhQ)) {
      humidityPct = round1(n);
    }
  }
  if (humidityPct == null) {
    humidityPct = deriveRelativeHumidityPct(tempC, dewC);
  }

  const { windDirDeg, windMph } = parseIsdWind(row.WND);
  const windGustMph = parseIsdGustMph(row.OC1);
  const { conditions, snowing } = decodeIsdPresentWeather(row.MW1, row.AW1);

  return {
    at: d.toISOString(),
    tempF,
    windMph,
    windGustMph,
    windDirDeg,
    humidityPct,
    conditions,
    snowing,
  };
}

/**
 * Fetches normalized hourly observations for a station between startUtc and endUtc.
 * Uses NWS API within the last 7 days, falling back to NCEI global-hourly for older dates.
 */
export async function hourlyObservations(
  stationId: string,
  startUtc: Date,
  endUtc: Date,
  options: NoaaFetchOptions & { lat?: number; lng?: number } = {},
): Promise<NormalizedHourlyObservation[]> {
  const now = options.now ?? new Date();
  const sevenDaysAgoMs = now.getTime() - NWS_RECENT_WINDOW_MS;
  const useNws = startUtc.getTime() >= sevenDaysAgoMs;

  if (useNws) {
    const params = new URLSearchParams({
      start: startUtc.toISOString(),
      end: endUtc.toISOString(),
    });
    const url = `https://api.weather.gov/stations/${encodeURIComponent(stationId)}/observations?${params.toString()}`;
    const res = await noaaFetch(url, { method: "GET" }, options);
    if (!res.ok) {
      throw new Error(`NWS observations lookup failed (${res.status}) for ${stationId}`);
    }
    const data = (await res.json()) as {
      features?: Array<Parameters<typeof normalizeNwsFeature>[0]>;
    };
    const obs = (data.features ?? [])
      .map(normalizeNwsFeature)
      .filter((o): o is NormalizedHourlyObservation => o !== null);
    obs.sort((a, b) => a.at.localeCompare(b.at));
    return obs;
  }

  // Older than 7 days: NCEI Access Data Service global-hourly
  // Step 1: resolve 11-digit USAF-WBAN station IDs via NCEI search when coordinates are given.
  let nceiStationIds: string[] = [];
  if (options.lat != null && options.lng != null) {
    const pad = 0.15;
    const searchParams = new URLSearchParams({
      dataset: "global-hourly",
      startDate: startUtc.toISOString().slice(0, 19),
      endDate: endUtc.toISOString().slice(0, 19),
      // NCEI bbox order: north,west,south,east
      bbox: `${(options.lat + pad).toFixed(4)},${(options.lng - pad).toFixed(4)},${(options.lat - pad).toFixed(4)},${(options.lng + pad).toFixed(4)}`,
      limit: "10",
    });
    const searchUrl = `https://www.ncei.noaa.gov/access/services/search/v1/data?${searchParams.toString()}`;
    const searchRes = await noaaFetch(searchUrl, { method: "GET" }, options);
    if (!searchRes.ok) {
      throw new Error(`NCEI station search failed (${searchRes.status}) for ${stationId}`);
    }
    const searchData = (await searchRes.json()) as {
      stations?: { buckets?: Array<{ key?: string }> };
      results?: Array<{ stations?: Array<{ id?: string }> }>;
    };
    const idSet = new Set<string>();
    for (const b of searchData.stations?.buckets ?? []) {
      if (b.key?.trim()) idSet.add(b.key.trim());
    }
    for (const r of searchData.results ?? []) {
      for (const s of r.stations ?? []) {
        if (s.id?.trim()) idSet.add(s.id.trim());
      }
    }
    nceiStationIds = [...idSet].slice(0, 10);
    if (nceiStationIds.length === 0) return [];
  } else {
    nceiStationIds = [stationId];
  }

  // Step 2: fetch hourly observations for the resolved NCEI station IDs.
  const params = new URLSearchParams({
    dataset: "global-hourly",
    stations: nceiStationIds.join(","),
    startDate: startUtc.toISOString().slice(0, 19),
    endDate: endUtc.toISOString().slice(0, 19),
    format: "json",
    dataTypes: "TMP,DEW,WND,OC1,MW1,AW1,CALL_SIGN",
  });

  const url = `https://www.ncei.noaa.gov/access/services/data/v1?${params.toString()}`;
  const res = await noaaFetch(url, { method: "GET" }, options);
  if (!res.ok) {
    throw new Error(`NCEI global-hourly lookup failed (${res.status}) for ${stationId}`);
  }
  const rows = (await res.json()) as NceiRow[];
  if (!Array.isArray(rows) || rows.length === 0) return [];

  // Prefer rows matching the exact ICAO CALL_SIGN when bbox returned multiple stations.
  const upperId = stationId.trim().toUpperCase();
  const matched = rows.filter(r => r.CALL_SIGN?.trim().toUpperCase() === upperId);
  // Never label observations from a different bbox station as this station.
  const selected = matched;

  const obs = selected
    .map(normalizeNceiRow)
    .filter((o): o is NormalizedHourlyObservation => o !== null);
  obs.sort((a, b) => a.at.localeCompare(b.at));
  return obs;
}

// -------------------- ACIS daily snowfall --------------------

export function parseAcisSnowValue(raw: unknown): DailySnowfallValue | null {
  if (raw == null) return null;
  const s = String(raw).trim().toUpperCase();
  if (!s || s === "M" || s === "S") return null;
  const accumulated = s.endsWith("A");
  const core = accumulated ? s.slice(0, -1).trim() : s;
  if (core === "T") {
    return { valueIn: 0, trace: true, accumulated };
  }
  const n = Number(core);
  if (!Number.isFinite(n) || n < 0) return null;
  return { valueIn: round1(n), trace: false, accumulated };
}

function enumerateDates(sdate: string, edate: string): string[] {
  const result: string[] = [];
  const cur = new Date(`${sdate}T00:00:00Z`);
  const end = new Date(`${edate}T00:00:00Z`);
  if (Number.isNaN(cur.getTime()) || Number.isNaN(end.getTime())) return result;
  while (cur.getTime() <= end.getTime() && result.length < 60) {
    result.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return result;
}

/**
 * Fetches daily snowfall observations from ACIS MultiStnData within a ±0.25° bbox
 * around (lat, lng) for the given calendar dates (YYYY-MM-DD).
 */
export async function dailySnowfall(
  lat: number,
  lng: number,
  dates: string[],
  options: NoaaFetchOptions = {},
): Promise<DailySnowfallStation[]> {
  if (!dates.length) return [];
  const sorted = [...new Set(dates)].sort();
  const sdate = sorted[0];
  const edate = sorted[sorted.length - 1];
  const requestedSet = new Set(sorted);
  const allDates = enumerateDates(sdate, edate);

  const body = {
    bbox: [
      Number((lng - 0.25).toFixed(4)),
      Number((lat - 0.25).toFixed(4)),
      Number((lng + 0.25).toFixed(4)),
      Number((lat + 0.25).toFixed(4)),
    ],
    sdate,
    edate,
    elems: [{ name: "snow" }],
    meta: ["name", "ll", "sids"],
  };

  const res = await noaaFetch(
    "https://data.rcc-acis.org/MultiStnData",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
    options,
  );
  if (!res.ok) {
    throw new Error(`ACIS MultiStnData lookup failed (${res.status})`);
  }

  const payload = (await res.json()) as {
    data?: Array<{
      meta?: { name?: string; ll?: [number, number]; sids?: string[] };
      data?: Array<string | string[]>;
    }>;
  };

  const stations: DailySnowfallStation[] = [];
  for (const entry of payload.data ?? []) {
    const name = entry.meta?.name?.trim();
    const ll = entry.meta?.ll;
    if (!name || !Array.isArray(ll) || ll.length < 2) continue;
    const stLng = Number(ll[0]);
    const stLat = Number(ll[1]);
    if (!Number.isFinite(stLat) || !Number.isFinite(stLng)) continue;

    const sid = entry.meta?.sids?.[0]?.split(/\s+/)[0] ?? name;
    const values: Record<string, DailySnowfallValue> = {};
    const series = entry.data ?? [];
    for (let i = 0; i < allDates.length && i < series.length; i++) {
      const dateStr = allDates[i];
      if (!requestedSet.has(dateStr)) continue;
      const cell = series[i];
      const raw = Array.isArray(cell) ? cell[0] : cell;
      const parsed = parseAcisSnowValue(raw);
      if (parsed) {
        values[dateStr] = parsed;
      }
    }

    stations.push({
      name,
      sid,
      lat: stLat,
      lng: stLng,
      distanceMi: haversineMiles(lat, lng, stLat, stLng),
      values,
    });
  }

  stations.sort((a, b) => a.distanceMi - b.distanceMi || a.sid.localeCompare(b.sid));
  return stations;
}

export const POINT_WEATHER_WINDOW_MS = 90 * 60 * 1000; // ±90 minutes

export interface PointWeatherReading {
  temperature: number | null;
  windSpeed: number | null;
  windDirection: number | null;
  humidity: number | null;
  conditions: string;
  recordedAt: string;
  stationName: string;
  stationDistanceMi: number;
}

/**
 * Fetches an official NOAA observation within ±90 minutes of targetDate by trying
 * the closest 5 NWS stations in distance order. Returns null if none has a reading.
 */
export async function fetchPointWeatherReading(
  lat: number,
  lng: number,
  targetDate: Date,
  options: NoaaFetchOptions & { cache?: StationCacheStore | null } = {},
): Promise<PointWeatherReading | null> {
  const stations = await nearestStations(lat, lng, options);
  if (!stations.length) return null;

  const targetMs = targetDate.getTime();
  const startUtc = new Date(targetMs - POINT_WEATHER_WINDOW_MS);
  const endUtc = new Date(targetMs + POINT_WEATHER_WINDOW_MS);

  for (const station of stations) {
    let observations: NormalizedHourlyObservation[];
    try {
      observations = await hourlyObservations(station.id, startUtc, endUtc, {
        ...options,
        lat: station.lat,
        lng: station.lng,
      });
    } catch {
      continue;
    }

    let best: NormalizedHourlyObservation | null = null;
    let bestDiff = Infinity;
    for (const obs of observations) {
      const diff = Math.abs(new Date(obs.at).getTime() - targetMs);
      if (diff <= POINT_WEATHER_WINDOW_MS && diff < bestDiff) {
        bestDiff = diff;
        best = obs;
      }
    }

    if (best) {
      return {
        temperature: best.tempF,
        windSpeed: best.windMph,
        windDirection: best.windDirDeg,
        humidity: best.humidityPct,
        conditions: best.conditions ?? "Unknown",
        recordedAt: best.at,
        stationName: station.name,
        stationDistanceMi: round1(station.distanceMi),
      };
    }
  }

  return null;
}

