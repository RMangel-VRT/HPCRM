// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  NOAA_ACCEPT_HEADER,
  NOAA_USER_AGENT,
  convertNwsSpeedToMph,
  convertNwsTempToF,
  dailySnowfall,
  decodeIsdPresentWeather,
  deriveRelativeHumidityPct,
  fetchPointWeatherReading,
  hourlyObservations,
  nearestStations,
  parseAcisSnowValue,
  parseIsdGustMph,
  parseIsdTempC,
  parseIsdWind,
  type NoaaStation,
  type StationCacheStore,
} from "./noaaWeather";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeMemoryCache(): StationCacheStore & { map: Map<string, { stations: NoaaStation[]; fetchedAt: Date }> } {
  const map = new Map<string, { stations: NoaaStation[]; fetchedAt: Date }>();
  return {
    map,
    async get(lat4, lng4) {
      return map.get(`${lat4},${lng4}`) ?? null;
    },
    async set(lat4, lng4, stations, fetchedAt) {
      map.set(`${lat4},${lng4}`, { stations, fetchedAt });
    },
  };
}

describe("noaaWeather service", () => {
  it("sorts nearest 5 stations by distance, sends required User-Agent/Accept headers, and caches for 30 days", async () => {
    const cache = makeMemoryCache();
    const seenHeaders: Array<{ url: string; ua: string | null; accept: string | null }> = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const h = new Headers(init?.headers);
      seenHeaders.push({ url, ua: h.get("User-Agent"), accept: h.get("Accept") });
      if (url.includes("/points/")) {
        return jsonResponse({ properties: { observationStations: "https://api.weather.gov/gridpoints/BOU/62,60/stations" } });
      }
      return jsonResponse({
        features: [
          { geometry: { coordinates: [-104.5, 39.7] }, properties: { stationIdentifier: "KFAR", name: "Far Station" } },
          { geometry: { coordinates: [-104.99, 39.74] }, properties: { stationIdentifier: "KNEAR", name: "Near Station" } },
          { geometry: { coordinates: [-104.88, 39.75] }, properties: { stationIdentifier: "KDEN", name: "Denver Intl" } },
          { geometry: { coordinates: [-105.12, 39.91] }, properties: { stationIdentifier: "KBJC", name: "Rocky Mountain Metro" } },
          { geometry: { coordinates: [-104.85, 39.57] }, properties: { stationIdentifier: "KAPA", name: "Centennial" } },
          { geometry: { coordinates: [-104.75, 39.72] }, properties: { stationIdentifier: "KBKF", name: "Buckley" } },
        ],
      });
    }) as unknown as typeof fetch;

    const now = new Date("2026-12-10T12:00:00Z");
    const first = await nearestStations(39.7392, -104.9903, { fetchImpl, cache, now });
    expect(first).toHaveLength(5);
    expect(first[0].id).toBe("KNEAR");
    expect(first[0].distanceMi).toBeLessThan(first[1].distanceMi);
    expect(first.map(s => s.id)).not.toContain("KFAR");
    expect(seenHeaders).toHaveLength(2);
    for (const h of seenHeaders) {
      expect(h.ua).toBe(NOAA_USER_AGENT);
      expect(h.accept).toBe(NOAA_ACCEPT_HEADER);
    }

    // Second call within 30 days hits cache without HTTP.
    const second = await nearestStations(39.7392, -104.9903, {
      fetchImpl,
      cache,
      now: new Date("2026-12-25T12:00:00Z"),
    });
    expect(second).toEqual(first);
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    // After 31 days cache expires and re-fetches.
    await nearestStations(39.7392, -104.9903, {
      fetchImpl,
      cache,
      now: new Date("2027-01-12T12:00:00Z"),
    });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it("retries once on 5xx responses", async () => {
    const cache = makeMemoryCache();
    let calls = 0;
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      calls++;
      const url = String(input);
      if (url.includes("/points/") && calls === 1) return new Response("error", { status: 503 });
      if (url.includes("/points/")) {
        return jsonResponse({ properties: { observationStations: "https://api.weather.gov/stations/list" } });
      }
      return jsonResponse({
        features: [
          { geometry: { coordinates: [-104.99, 39.74] }, properties: { stationIdentifier: "KDEN", name: "Denver" } },
        ],
      });
    }) as unknown as typeof fetch;

    const stations = await nearestStations(39.74, -104.99, { fetchImpl, cache });
    expect(stations).toHaveLength(1);
    expect(calls).toBe(3);
  });

  it("converts NWS °C → °F and km/h → mph while keeping nulls intact", async () => {
    expect(convertNwsTempToF({ value: 0, unitCode: "wmoUnit:degC" })).toBe(32);
    expect(convertNwsTempToF({ value: -10, unitCode: "wmoUnit:degC" })).toBe(14);
    expect(convertNwsTempToF({ value: null, unitCode: "wmoUnit:degC" })).toBeNull();
    expect(convertNwsSpeedToMph({ value: 40.2336, unitCode: "wmoUnit:km_h-1" })).toBe(25);
    expect(convertNwsSpeedToMph({ value: 10, unitCode: "wmoUnit:m_s-1" })).toBe(22.4);
    expect(convertNwsSpeedToMph({ value: null, unitCode: "wmoUnit:km_h-1" })).toBeNull();

    const now = new Date("2026-12-10T18:00:00Z");
    const fetchImpl = vi.fn(async () => jsonResponse({
      features: [
        {
          properties: {
            timestamp: "2026-12-10T15:00:00+00:00",
            temperature: { value: -10, unitCode: "wmoUnit:degC" },
            windSpeed: { value: 24.14, unitCode: "wmoUnit:km_h-1" },
            windGust: { value: null, unitCode: "wmoUnit:km_h-1" },
            windDirection: { value: 310, unitCode: "wmoUnit:degree_(angle)" },
            relativeHumidity: { value: 78, unitCode: "wmoUnit:percent" },
            textDescription: "Light Snow",
            presentWeather: [{ weather: "snow" }],
          },
        },
      ],
    })) as unknown as typeof fetch;

    const obs = await hourlyObservations("KDEN", new Date("2026-12-10T14:00:00Z"), new Date("2026-12-10T16:00:00Z"), {
      fetchImpl,
      now,
    });
    expect(obs).toHaveLength(1);
    expect(obs[0]).toMatchObject({
      at: "2026-12-10T15:00:00.000Z",
      tempF: 14,
      windMph: 15,
      windGustMph: null,
      windDirDeg: 310,
      humidityPct: 78,
      conditions: "Light Snow",
      snowing: true,
    });
  });

  it("falls back to NCEI global-hourly for 10-day-old dates and parses packed ISD fields", async () => {
    expect(parseIsdTempC("-0100,1")).toBe(-10);
    expect(parseIsdTempC("+9999,9")).toBeNull();
    expect(parseIsdTempC("-0100,3")).toBeNull(); // erroneous quality flag
    expect(parseIsdWind("310,1,N,0051,1")).toEqual({ windDirDeg: 310, windMph: 11.4 });
    expect(parseIsdWind("999,9,9,9999,9")).toEqual({ windDirDeg: null, windMph: null });
    expect(parseIsdGustMph("0112,1")).toBe(25.1);
    expect(parseIsdGustMph("9999,9")).toBeNull();
    expect(deriveRelativeHumidityPct(0, 0)).toBe(100);
    expect(decodeIsdPresentWeather("71,1", null)).toEqual({ conditions: "Snow", snowing: true });
    expect(decodeIsdPresentWeather(null, "34,1")).toEqual({ conditions: "Fog", snowing: false });
    expect(decodeIsdPresentWeather("22,1", null)).toEqual({ conditions: "Snow during the preceding hour", snowing: false });

    const now = new Date("2026-12-12T18:00:00Z");
    const start = new Date("2026-12-02T10:00:00Z");
    const end = new Date("2026-12-02T20:00:00Z");
    const seenUrls: string[] = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.includes("/search/v1/data")) {
        return jsonResponse({ stations: { buckets: [{ key: "72565003017" }] } });
      }
      return jsonResponse([
        {
          DATE: "2026-12-02T11:53:00",
          CALL_SIGN: "KDEN ",
          TMP: "-0100,1",
          DEW: "-0120,1",
          WND: "320,1,N,0050,1",
          OC1: "0112,1",
          MW1: "71,1",
        },
        {
          DATE: "2026-12-02T12:53:00",
          CALL_SIGN: "KOTHER",
          TMP: "+0200,1",
        },
      ]);
    }) as unknown as typeof fetch;

    const obs = await hourlyObservations("KDEN", start, end, {
      fetchImpl,
      now,
      lat: 39.86,
      lng: -104.67,
    });
    expect(seenUrls[0]).toContain("ncei.noaa.gov/access/services/search/v1/data");
    expect(seenUrls[1]).toContain("ncei.noaa.gov/access/services/data/v1");
    expect(seenUrls[1]).toContain("stations=72565003017");
    expect(obs).toHaveLength(1); // filtered out KOTHER
    expect(obs[0]).toMatchObject({
      at: "2026-12-02T11:53:00.000Z",
      tempF: 14,
      windDirDeg: 320,
      windMph: 11.2,
      windGustMph: 25.1,
      conditions: "Snow",
      snowing: true,
    });
    expect(obs[0].humidityPct).toBeGreaterThan(70);
  });

  it("parses ACIS daily snowfall T, M, and A values and sorts by distance", async () => {
    expect(parseAcisSnowValue("T")).toEqual({ valueIn: 0, trace: true, accumulated: false });
    expect(parseAcisSnowValue("M")).toBeNull();
    expect(parseAcisSnowValue("3.5A")).toEqual({ valueIn: 3.5, trace: false, accumulated: true });
    expect(parseAcisSnowValue("2.4")).toEqual({ valueIn: 2.4, trace: false, accumulated: false });

    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(String(input)).toBe("https://data.rcc-acis.org/MultiStnData");
      const h = new Headers(init?.headers);
      expect(h.get("User-Agent")).toBe(NOAA_USER_AGENT);
      return jsonResponse({
        data: [
          {
            meta: { name: "FAR OBSERVER", ll: [-104.7, 39.9], sids: ["CO-FAR 10"] },
            data: [["1.0"], ["M"]],
          },
          {
            meta: { name: "THORNTON 2.1 NE", ll: [-104.95, 39.89], sids: ["CO-AD-123 10"] },
            data: [["T"], ["3.5A"]],
          },
        ],
      });
    }) as unknown as typeof fetch;

    const stations = await dailySnowfall(39.88, -104.96, ["2026-12-02", "2026-12-03"], { fetchImpl });
    expect(stations).toHaveLength(2);
    expect(stations[0].name).toBe("THORNTON 2.1 NE");
    expect(stations[0].values).toEqual({
      "2026-12-02": { valueIn: 0, trace: true, accumulated: false },
      "2026-12-03": { valueIn: 3.5, trace: false, accumulated: true },
    });
    expect(stations[1].values).toEqual({
      "2026-12-02": { valueIn: 1, trace: false, accumulated: false },
    });
  });

  it("fetchPointWeatherReading tries nearest stations in order within ±90 min and returns null when none match", async () => {
    const cache = makeMemoryCache();
    cache.map.set("39.7400,-104.9900", {
      fetchedAt: new Date("2026-12-10T10:00:00Z"),
      stations: [
        { id: "KONE", name: "Station One", lat: 39.74, lng: -104.99, distanceMi: 1.2 },
        { id: "KTWO", name: "Station Two", lat: 39.78, lng: -104.95, distanceMi: 4.5 },
      ],
    });
    const now = new Date("2026-12-10T16:00:00Z");
    const target = new Date("2026-12-10T15:00:00Z");

    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/KONE/")) {
        // Outside 90-minute window (2 hours earlier)
        return jsonResponse({
          features: [{ properties: { timestamp: "2026-12-10T12:00:00Z", temperature: { value: 5, unitCode: "wmoUnit:degC" } } }],
        });
      }
      return jsonResponse({
        features: [
          {
            properties: {
              timestamp: "2026-12-10T14:53:00Z",
              temperature: { value: 10, unitCode: "wmoUnit:degC" },
              windSpeed: { value: 16.0934, unitCode: "wmoUnit:km_h-1" },
              windDirection: { value: 180 },
              relativeHumidity: { value: 45 },
              textDescription: "Clear",
            },
          },
        ],
      });
    }) as unknown as typeof fetch;

    const reading = await fetchPointWeatherReading(39.74, -104.99, target, { fetchImpl, cache, now });
    expect(reading).toEqual({
      temperature: 50,
      windSpeed: 10,
      windDirection: 180,
      humidity: 45,
      conditions: "Clear",
      recordedAt: "2026-12-10T14:53:00.000Z",
      stationName: "Station Two",
      stationDistanceMi: 4.5,
    });

    const emptyFetch = vi.fn(async () => jsonResponse({ features: [] })) as unknown as typeof fetch;
    const none = await fetchPointWeatherReading(39.74, -104.99, target, { fetchImpl: emptyFetch, cache, now });
    expect(none).toBeNull();
  });
});
