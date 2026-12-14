import { and, eq } from "drizzle-orm";
import { weatherStationCache } from "@workspace/db";
import { db } from "../db";

export const NOAA_USER_AGENT = "HighPlainsCRM (info@highplainsprop.com)";
export const NOAA_ACCEPT_HEADER = "application/geo+json";
export const NOAA_TIMEOUT_MS = 10_000;
export const ACIS_TIMEOUT_MS = 30_000;
export const ACIS_BBOX_PAD_DEG = 0.15;
export const GHCNH_DOWNLOAD_TIMEOUT_MS = 60_000;
export const STATION_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const NWS_RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const GHCNH_STATION_LIST_URL =
  "https://www.ncei.noaa.gov/oa/global-historical-climatology-network/hourly/doc/ghcnh-station-list.csv";
export const GHCNH_STATION_CACHE_LAT4 = "999.0000";
export const GHCNH_STATION_CACHE_LNG4 = "999.0000";
export const GHCNH_MAX_FALLBACK_DISTANCE_MI = 15;

export interface NoaaStation {
  id: string;
  name: string;
  lat: number;
  lng: number;
  distanceMi: number;
  icao?: string | null;
}

export interface NormalizedHourlyObservation {
  at: string; // UTC ISO string
  tempF: number | null;
  windMph: number | null;
  windGustMph: number | null;
  windDirDeg: number | null;
  humidityPct: number | null;
  precipMm?: number | null;
  conditions: string | null;
  snowing: boolean;
  raining?: boolean;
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

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; code?: string; message?: string };
  return (
    e.name === "AbortError" ||
    e.code === "ABORT_ERR" ||
    (typeof e.message === "string" && /abort/i.test(e.message))
  );
}

/**
 * Fetch helper with NOAA User-Agent + Accept headers, configurable timeout,
 * and one retry on 5xx (and optionally on abort/timeout).
 */
async function noaaFetch(
  url: string,
  init: RequestInit = {},
  options: NoaaFetchOptions & { retryOnAbort?: boolean } = {},
): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? NOAA_TIMEOUT_MS;
  const retryOnAbort = options.retryOnAbort ?? false;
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
    } catch (err) {
      if (retryOnAbort && attempt === 0 && isAbortError(err)) {
        continue;
      }
      throw err;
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
const RAIN_TEXT_RE = /\brain\b|drizzle|rain\s+shower/i;
const RAIN_PW_VALUES = new Set(["rain", "drizzle", "rain_showers", "freezing_rain", "freezing_drizzle"]);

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

function isRainingFromNws(textDescription: string | null | undefined, presentWeather?: NwsPresentWeather[] | null): boolean {
  if (textDescription && RAIN_TEXT_RE.test(textDescription)) return true;
  if (Array.isArray(presentWeather)) {
    for (const pw of presentWeather) {
      if (pw.weather && RAIN_PW_VALUES.has(pw.weather.toLowerCase())) return true;
      if (pw.rawString && /(?:^|[-+])(?:SH|FZ)?(?:RA|DZ)\b/i.test(pw.rawString)) return true;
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
    raining: isRainingFromNws(text, p.presentWeather),
  };
}

// -------------------- GHCNh (hourly archive) parsing & station mapping --------------------

/** Streaming fetch with NOAA User-Agent, configurable timeout (60s for GHCNh PSV), and one retry on 5xx. */
async function noaaFetchStreaming(
  url: string,
  init: RequestInit = {},
  options: NoaaFetchOptions = {},
): Promise<{ response: Response; cleanup: () => void }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? NOAA_TIMEOUT_MS;
  const headers = new Headers(init.headers);
  if (!headers.has("User-Agent")) headers.set("User-Agent", NOAA_USER_AGENT);
  if (!headers.has("Accept")) headers.set("Accept", NOAA_ACCEPT_HEADER);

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
        clearTimeout(timer);
        try { await response.body?.cancel(); } catch { /* ignore */ }
        continue;
      }
      return { response, cleanup: () => clearTimeout(timer) };
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  }
  throw new Error(`NOAA streaming fetch failed for ${url}`);
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  fields.push(cur.trim());
  return fields;
}

export interface GhcnhStation {
  id: string;
  name: string;
  lat: number;
  lng: number;
  icao: string | null;
}

/**
 * Parses NOAA's ghcnh-station-list.csv (headered or headerless) and keeps only
 * US (ISO_CODE === "US") stations, optionally filtered within ~1° of (refLat, refLng).
 */
export function parseGhcnhStationListCsv(
  csvText: string,
  refLat?: number,
  refLng?: number,
  radiusDeg = 1.2,
): GhcnhStation[] {
  const lines = csvText.split(/\r?\n/);
  let idxId = 0;
  let idxLat = 1;
  let idxLng = 2;
  let idxName = 5;
  let idxIcao = 9;
  let idxIso = 10;
  let startRow = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw) continue;
    const cols = parseCsvLine(raw).map(c => c.toUpperCase());
    if (cols.includes("GHCN_ID")) {
      idxId = cols.indexOf("GHCN_ID");
      idxLat = cols.indexOf("LATITUDE");
      idxLng = cols.indexOf("LONGITUDE");
      idxName = cols.indexOf("NAME");
      idxIcao = cols.indexOf("ICAO");
      idxIso = cols.indexOf("ISO_CODE");
      startRow = i + 1;
    } else {
      startRow = i;
    }
    break;
  }

  const out: GhcnhStation[] = [];
  for (let i = startRow; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw) continue;
    const cols = parseCsvLine(raw);
    const iso = (cols[idxIso] ?? "").trim().toUpperCase();
    if (iso !== "US") continue;

    const id = (cols[idxId] ?? "").trim();
    const lat = Number(cols[idxLat]);
    const lng = Number(cols[idxLng]);
    if (!id || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;

    if (refLat != null && refLng != null) {
      if (Math.abs(lat - refLat) > radiusDeg || Math.abs(lng - refLng) > radiusDeg) continue;
    }

    const name = (cols[idxName] ?? "").trim() || id;
    const icaoRaw = (cols[idxIcao] ?? "").trim().toUpperCase();
    out.push({
      id,
      name,
      lat,
      lng,
      icao: icaoRaw || null,
    });
  }
  return out;
}

/**
 * Resolves an NWS station (ICAO id + optional coordinates) to a GHCNh station ID.
 * Uses cached regional US stations in weather_station_cache (lat4=999, lng4=999) for 30 days.
 */
export async function resolveGhcnhStation(
  stationId: string,
  lat: number | undefined,
  lng: number | undefined,
  options: NoaaFetchOptions & { cache?: StationCacheStore | null } = {},
): Promise<GhcnhStation | null> {
  const now = options.now ?? new Date();
  const cache = options.cache === undefined ? defaultStationCacheStore : options.cache;
  const upperIcao = stationId.trim().toUpperCase();

  let stations: GhcnhStation[] | null = null;
  if (cache) {
    try {
      const cached = await cache.get(GHCNH_STATION_CACHE_LAT4, GHCNH_STATION_CACHE_LNG4);
      if (cached && now.getTime() - cached.fetchedAt.getTime() < STATION_CACHE_TTL_MS && cached.stations.length > 0) {
        stations = cached.stations.map(s => ({
          id: s.id,
          name: s.name,
          lat: s.lat,
          lng: s.lng,
          icao: s.icao ?? null,
        }));
      }
    } catch {
      // Cache read failure must not block lookup.
    }
  }

  if (!stations) {
    const res = await noaaFetch(
      GHCNH_STATION_LIST_URL,
      { method: "GET", headers: { Accept: "text/csv,text/plain,*/*" } },
      options,
    );
    if (!res.ok) {
      throw new Error(`GHCNh station list download failed (${res.status})`);
    }
    const csvText = await res.text();
    stations = parseGhcnhStationListCsv(csvText, lat, lng);

    if (cache && stations.length > 0) {
      try {
        await cache.set(
          GHCNH_STATION_CACHE_LAT4,
          GHCNH_STATION_CACHE_LNG4,
          stations.map(s => ({
            id: s.id,
            name: s.name,
            lat: s.lat,
            lng: s.lng,
            distanceMi: 0,
            icao: s.icao,
          })),
          now,
        );
      } catch {
        // Cache write failure must not fail lookup.
      }
    }
  }

  // 1. Exact ICAO match (e.g. KDEN -> USW00003017)
  const exact = stations.find(s => s.icao && s.icao.toUpperCase() === upperIcao);
  if (exact) return exact;

  // Also allow passing a GHCN_ID directly
  const byId = stations.find(s => s.id.toUpperCase() === upperIcao);
  if (byId) return byId;

  // 2. Fallback: nearest GHCNh station within 15 miles of the NWS station's coordinates
  if (lat != null && lng != null) {
    let best: GhcnhStation | null = null;
    let bestDist = Infinity;
    for (const s of stations) {
      const d = haversineMiles(lat, lng, s.lat, s.lng);
      if (d <= GHCNH_MAX_FALLBACK_DISTANCE_MI && d < bestDist) {
        bestDist = d;
        best = s;
      }
    }
    if (best) return best;
  }

  return null;
}

/**
 * Decodes GHCNh present-weather tokens like "SN:71", "-SN:03", "SHSN:86", "RA:61", "TS:95", "FG:49".
 */
export function decodeGhcnhPresentWeather(
  ...rawTokens: Array<string | null | undefined>
): { conditions: string | null; snowing: boolean; raining: boolean } {
  let snowing = false;
  let raining = false;
  const labels: string[] = [];

  for (const raw of rawTokens) {
    if (!raw) continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    // Split on spaces/commas if multiple phenomena appear in one cell
    for (const part of trimmed.split(/[\s,]+/)) {
      const token = part.trim();
      if (!token) continue;
      const code = token.split(":")[0].toUpperCase();
      if (!code) continue;

      const isLight = code.startsWith("-");
      const isHeavy = code.startsWith("+");
      const base = code.replace(/^[-+]/, "");

      if (base.includes("SN") || base === "SG") {
        snowing = true;
        if (base.includes("BLSN")) labels.push("Blowing snow");
        else if (base.includes("DRSN")) labels.push("Drifting snow");
        else if (base.includes("SHSN")) labels.push("Snow showers");
        else if (isLight) labels.push("Light snow");
        else if (isHeavy) labels.push("Heavy snow");
        else labels.push("Snow");
      } else if (base.includes("RA") || base.includes("DZ")) {
        raining = true;
        if (base.includes("FZRA")) labels.push("Freezing rain");
        else if (base.includes("FZDZ")) labels.push("Freezing drizzle");
        else if (base.includes("SHRA")) labels.push("Rain showers");
        else if (base.includes("DZ")) labels.push(isLight ? "Light drizzle" : "Drizzle");
        else if (isLight) labels.push("Light rain");
        else if (isHeavy) labels.push("Heavy rain");
        else labels.push("Rain");
      } else if (base.includes("TS")) {
        labels.push("Thunderstorm");
      } else if (base.includes("FG")) {
        labels.push("Fog");
      } else if (base === "BR") {
        labels.push("Mist");
      } else if (base === "HZ") {
        labels.push("Haze");
      } else if (base.includes("PL") || base.includes("IP")) {
        labels.push("Sleet");
      } else if (base.includes("GR") || base.includes("GS")) {
        labels.push("Hail");
      }
    }
  }

  const unique = [...new Set(labels)];
  let conditions: string | null = null;
  if (snowing && raining) {
    conditions = "Rain and snow";
  } else if (unique.length > 0) {
    conditions = unique[0];
  }
  return { conditions, snowing, raining };
}

function parseOptionalNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

interface GhcnhCandidateRow {
  ms: number;
  isFm15: boolean;
  obs: NormalizedHourlyObservation;
}

/**
 * Streams a GHCNh pipe-separated (PSV) response line by line, looking up columns by header name
 * and keeping only non-empty rows inside [startUtc, endUtc]. Prefers FM15 rows per UTC hour.
 */
export async function parseGhcnhPsvStream(
  response: Response,
  startUtc: Date,
  endUtc: Date,
): Promise<NormalizedHourlyObservation[]> {
  const startMs = startUtc.getTime();
  const endMs = endUtc.getTime();

  let headerParsed = false;
  let idxDate = -1;
  let idxReportType = -1;
  let idxTemp = -1;
  let idxWindSpeed = -1;
  let idxWindGust = -1;
  let idxWindDir = -1;
  let idxRh = -1;
  let idxPrecip = -1;
  let idxMw1 = -1;
  let idxAw1 = -1;
  let idxAu1 = -1;

  const candidates: GhcnhCandidateRow[] = [];

  const processLine = (rawLine: string) => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (!line.trim()) return;

    if (!headerParsed) {
      headerParsed = true;
      const headers = line.split("|").map(h => h.trim().toLowerCase());
      const findCol = (name: string) => headers.indexOf(name.toLowerCase());
      idxDate = findCol("date");
      idxReportType = findCol("report_type");
      idxTemp = findCol("temperature");
      idxWindSpeed = findCol("wind_speed");
      idxWindGust = findCol("wind_gust");
      idxWindDir = findCol("wind_direction");
      idxRh = findCol("relative_humidity");
      idxPrecip = findCol("precipitation");
      idxMw1 = findCol("pres_wx_mw1");
      idxAw1 = findCol("pres_wx_aw1");
      idxAu1 = findCol("pres_wx_au1");
      return;
    }

    if (idxDate < 0) return;
    const cols = line.split("|");
    const dateRaw = (cols[idxDate] ?? "").trim();
    if (!dateRaw) return;
    const isoInput = /(?:Z|[+-]\d{2}:?\d{2})$/.test(dateRaw) ? dateRaw : `${dateRaw}Z`;
    const ms = Date.parse(isoInput);
    if (Number.isNaN(ms) || ms < startMs || ms > endMs) return;

    const tempC = idxTemp >= 0 ? parseOptionalNumber(cols[idxTemp]) : null;
    const windMs = idxWindSpeed >= 0 ? parseOptionalNumber(cols[idxWindSpeed]) : null;
    const gustMs = idxWindGust >= 0 ? parseOptionalNumber(cols[idxWindGust]) : null;
    const windDir = idxWindDir >= 0 ? parseOptionalNumber(cols[idxWindDir]) : null;
    const rh = idxRh >= 0 ? parseOptionalNumber(cols[idxRh]) : null;
    const precipMm = idxPrecip >= 0 ? parseOptionalNumber(cols[idxPrecip]) : null;

    const wx = decodeGhcnhPresentWeather(
      idxMw1 >= 0 ? cols[idxMw1] : null,
      idxAw1 >= 0 ? cols[idxAw1] : null,
      idxAu1 >= 0 ? cols[idxAu1] : null,
    );

    const tempF = tempC != null ? round1((tempC * 9) / 5 + 32) : null;
    const windMph = windMs != null ? round1(windMs * 2.236936) : null;
    const windGustMph = gustMs != null ? round1(gustMs * 2.236936) : null;
    const windDirDeg = windDir != null ? Math.round(windDir) : null;
    const humidityPct = rh != null ? round1(rh) : null;

    // Skip rows where every value is empty
    if (
      tempF == null &&
      windMph == null &&
      windGustMph == null &&
      windDirDeg == null &&
      humidityPct == null &&
      precipMm == null &&
      wx.conditions == null &&
      !wx.snowing &&
      !wx.raining
    ) {
      return;
    }

    const reportTypeRaw = idxReportType >= 0 ? (cols[idxReportType] ?? "").trim().toUpperCase().replace(/-/g, "") : "";
    const isFm15 = reportTypeRaw === "FM15";

    candidates.push({
      ms,
      isFm15,
      obs: {
        at: new Date(ms).toISOString(),
        tempF,
        windMph,
        windGustMph,
        windDirDeg,
        humidityPct,
        precipMm,
        conditions: wx.conditions,
        snowing: wx.snowing,
        raining: wx.raining,
      },
    });
  };

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let carry = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        carry += decoder.decode(value, { stream: true });
        let nl = carry.indexOf("\n");
        while (nl !== -1) {
          processLine(carry.slice(0, nl));
          carry = carry.slice(nl + 1);
          nl = carry.indexOf("\n");
        }
      }
      carry += decoder.decode();
      if (carry) processLine(carry);
    } finally {
      reader.releaseLock();
    }
  } else {
    const text = await response.text();
    for (const line of text.split("\n")) {
      processLine(line);
    }
  }

  // Prefer FM15 (hourly METAR) rows; use FM16 and 5-minute rows only to fill hours that have no FM15.
  const byHour = new Map<number, GhcnhCandidateRow[]>();
  for (const row of candidates) {
    const hourBucket = Math.floor(row.ms / 3600000);
    const list = byHour.get(hourBucket);
    if (list) list.push(row);
    else byHour.set(hourBucket, [row]);
  }

  const kept: NormalizedHourlyObservation[] = [];
  for (const rows of byHour.values()) {
    const fm15Rows = rows.filter(r => r.isFm15);
    const chosen = fm15Rows.length > 0 ? fm15Rows : rows;
    for (const r of chosen) kept.push(r.obs);
  }

  kept.sort((a, b) => a.at.localeCompare(b.at));
  return kept;
}

/**
 * Fetches normalized hourly observations for a station between startUtc and endUtc.
 * Uses NWS API within the last 7 days, falling back to NOAA GHCNh yearly PSV files for older dates.
 */
export async function hourlyObservations(
  stationId: string,
  startUtc: Date,
  endUtc: Date,
  options: NoaaFetchOptions & { lat?: number; lng?: number; cache?: StationCacheStore | null } = {},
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

  // Older than 7 days: GHCNh yearly PSV archive
  const ghcnhStation = await resolveGhcnhStation(stationId, options.lat, options.lng, options);
  if (!ghcnhStation) return [];

  const startYear = startUtc.getUTCFullYear();
  const endYear = endUtc.getUTCFullYear();
  const allObs: NormalizedHourlyObservation[] = [];

  for (let year = startYear; year <= endYear; year++) {
    const url = `https://www.ncei.noaa.gov/oa/global-historical-climatology-network/hourly/access/by-year/${year}/psv/GHCNh_${encodeURIComponent(ghcnhStation.id)}_${year}.psv`;
    const { response, cleanup } = await noaaFetchStreaming(
      url,
      { method: "GET", headers: { Accept: "text/plain,*/*" } },
      { ...options, timeoutMs: options.timeoutMs ?? GHCNH_DOWNLOAD_TIMEOUT_MS },
    );
    try {
      if (response.status === 404) {
        try { await response.body?.cancel(); } catch { /* ignore */ }
        continue;
      }
      if (!response.ok) {
        try { await response.body?.cancel(); } catch { /* ignore */ }
        throw new Error(`GHCNh observations lookup failed (${response.status}) for ${ghcnhStation.id} (${year})`);
      }
      const yearObs = await parseGhcnhPsvStream(response, startUtc, endUtc);
      allObs.push(...yearObs);
    } finally {
      cleanup();
    }
  }

  allObs.sort((a, b) => a.at.localeCompare(b.at));
  return allObs;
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
 * Fetches daily snowfall observations from ACIS MultiStnData within a bbox
 * (defaults to ±0.25° around (lat, lng)) for the given calendar dates (YYYY-MM-DD).
 * Uses a 30-second timeout with one retry on abort or 5xx.
 */
export async function dailySnowfall(
  lat: number,
  lng: number,
  dates: string[],
  options: NoaaFetchOptions & { bbox?: [number, number, number, number] } = {},
): Promise<DailySnowfallStation[]> {
  if (!dates.length) return [];
  const sorted = [...new Set(dates)].sort();
  const sdate = sorted[0];
  const edate = sorted[sorted.length - 1];
  const requestedSet = new Set(sorted);
  const allDates = enumerateDates(sdate, edate);

  const bbox = options.bbox ?? [
    Number((lng - 0.25).toFixed(4)),
    Number((lat - 0.25).toFixed(4)),
    Number((lng + 0.25).toFixed(4)),
    Number((lat + 0.25).toFixed(4)),
  ];

  const body = {
    bbox,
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
    {
      ...options,
      timeoutMs: options.timeoutMs ?? ACIS_TIMEOUT_MS,
      retryOnAbort: true,
    },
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

