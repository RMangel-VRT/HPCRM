// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  GHCNH_STATION_CACHE_LAT4,
  GHCNH_STATION_CACHE_LNG4,
  NOAA_ACCEPT_HEADER,
  NOAA_USER_AGENT,
  convertNwsSpeedToMph,
  convertNwsTempToF,
  dailySnowfall,
  decodeGhcnhPresentWeather,
  fetchPointWeatherReading,
  hourlyObservations,
  nearestStations,
  parseAcisSnowValue,
  parseGhcnhPsvStream,
  parseGhcnhStationListCsv,
  resolveGhcnhStation,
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

  it("parses GHCNh station list, maps KDEN by ICAO, falls back to nearest within 15 mi, and caches for 30 days", async () => {
    const csv = [
      "GHCN_ID,LATITUDE,LONGITUDE,ELEVATION,STATE,NAME,GSN,(US)HCN_(US)CRN,WMO_ID,ICAO,ISO_CODE",
      "USW00003017,39.8328,-104.6575,1650.2,CO,\"DENVER INTL AP\",,,72565,KDEN,US",
      "USW00093067,39.5701,-104.8493,1793.7,CO,\"CENTENNIAL AP\",,,72466,KAPA,US",
      "USW00000099,39.9088,-105.1172,1723.0,CO,\"NEARBY NO ICAO\",,,,,US",
      "CAW00000001,39.8500,-104.6600,1650.0,ON,\"FOREIGN STATION\",,,,KFOR,CA",
      "USW00099999,45.0000,-120.0000,500.0,OR,\"FAR AWAY US\",,,,KFAR,US",
    ].join("\n");

    const parsed = parseGhcnhStationListCsv(csv, 39.85, -104.85);
    expect(parsed.map(s => s.id)).toEqual(["USW00003017", "USW00093067", "USW00000099"]);

    const cache = makeMemoryCache();
    const fetchImpl = vi.fn(async () => new Response(csv, { status: 200 })) as unknown as typeof fetch;
    const now = new Date("2026-12-14T12:00:00Z");

    const kden = await resolveGhcnhStation("KDEN", 39.86, -104.67, { fetchImpl, cache, now });
    expect(kden?.id).toBe("USW00003017");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(cache.map.has(`${GHCNH_STATION_CACHE_LAT4},${GHCNH_STATION_CACHE_LNG4}`)).toBe(true);

    // Second lookup within 30 days hits cache, no HTTP download.
    const fallback = await resolveGhcnhStation("KNOICAO", 39.91, -105.11, {
      fetchImpl,
      cache,
      now: new Date("2026-12-28T12:00:00Z"),
    });
    expect(fallback?.id).toBe("USW00000099");
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // More than 15 miles from every cached station returns null.
    const tooFar = await resolveGhcnhStation("KUNKNOWN", 40.5, -105.9, { fetchImpl, cache, now });
    expect(tooFar).toBeNull();
  });

  it("parses GHCNh PSV by header name, converts units, decodes snow/rain, skips empty rows, prefers FM15, and streams large files", async () => {
    expect(decodeGhcnhPresentWeather("-SN:03")).toEqual({ conditions: "Light snow", snowing: true, raining: false });
    expect(decodeGhcnhPresentWeather("SHSN:86")).toEqual({ conditions: "Snow showers", snowing: true, raining: false });
    expect(decodeGhcnhPresentWeather("RA:61")).toEqual({ conditions: "Rain", snowing: false, raining: true });
    expect(decodeGhcnhPresentWeather("RA:61", "-SN:03")).toEqual({ conditions: "Rain and snow", snowing: true, raining: true });

    // Reordered columns to prove lookup by header name, not position.
    const header = "pres_wx_AW1|wind_gust|Report_Type|temperature|DATE|wind_speed|wind_direction|relative_humidity|precipitation|pres_wx_MW1|pres_wx_AU1";
    const lines = [
      header,
      // Out of window (before)
      "|12.0|FM-15|-5.0|2026-12-05T08:53:00|4.0|310|80|0.5||",
      // Empty row inside window -> skipped
      "||FM-15||2026-12-05T11:10:00||||||",
      // Hour 11: both FM-15 and FM-16 -> prefer FM-15 only
      "-SN:03|11.2|FM-15|-10.0|2026-12-05T11:53:00|5.0|320|82|1.2||",
      "SHSN:86|15.0|FM-16|-9.0|2026-12-05T11:20:00|6.0|315|85|0.4||",
      // Hour 12: only FM-16 -> kept to fill hour with no FM-15
      "|9.0|FM-16|1.0|2026-12-05T12:15:00|4.5|180|90|2.0|RA:61|",
      // Out of window (after)
      "||FM-15|2.0|2026-12-05T16:53:00|3.0|180|70|0.0||",
    ];
    // Add 3,000 extra out-of-window rows to verify streaming keeps only window rows.
    for (let i = 0; i < 3000; i++) {
      lines.push(`||FM-15|5.0|2026-06-01T00:00:00|2.0|180|50|0.0||`);
    }

    const encoder = new TextEncoder();
    const fullText = lines.join("\n");
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunkSize = 4096;
        for (let off = 0; off < fullText.length; off += chunkSize) {
          controller.enqueue(encoder.encode(fullText.slice(off, off + chunkSize)));
        }
        controller.close();
      },
    });
    const res = new Response(stream, { status: 200 });

    const obs = await parseGhcnhPsvStream(
      res,
      new Date("2026-12-05T11:00:00Z"),
      new Date("2026-12-05T13:00:00Z"),
    );

    expect(obs).toHaveLength(2);
    expect(obs[0]).toMatchObject({
      at: "2026-12-05T11:53:00.000Z",
      tempF: 14,
      windMph: 11.2,
      windGustMph: 25.1,
      windDirDeg: 320,
      humidityPct: 82,
      precipMm: 1.2,
      conditions: "Light snow",
      snowing: true,
      raining: false,
    });
    expect(obs[1]).toMatchObject({
      at: "2026-12-05T12:15:00.000Z",
      tempF: 33.8,
      windMph: 10.1,
      conditions: "Rain",
      snowing: false,
      raining: true,
    });
  });

  it("reads both yearly GHCNh files when a window crosses Jan 1", async () => {
    const cache = makeMemoryCache();
    cache.map.set(`${GHCNH_STATION_CACHE_LAT4},${GHCNH_STATION_CACHE_LNG4}`, {
      fetchedAt: new Date("2026-01-15T12:00:00Z"),
      stations: [{ id: "USW00003017", name: "DENVER INTL AP", lat: 39.83, lng: -104.66, distanceMi: 0, icao: "KDEN" }],
    });

    const seenUrls: string[] = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      seenUrls.push(url);
      const header = "DATE|Report_Type|temperature|wind_speed|pres_wx_AW1";
      if (url.includes("_2025.psv")) {
        return new Response(`${header}\n2025-12-31T23:53:00|FM-15|-5.0|4.0|-SN:03\n`, { status: 200 });
      }
      if (url.includes("_2026.psv")) {
        return new Response(`${header}\n2026-01-01T00:53:00|FM-15|-6.0|5.0|SN:71\n`, { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const obs = await hourlyObservations(
      "KDEN",
      new Date("2025-12-31T22:00:00Z"),
      new Date("2026-01-01T02:00:00Z"),
      { fetchImpl, cache, now: new Date("2026-01-15T12:00:00Z"), lat: 39.83, lng: -104.66 },
    );

    expect(seenUrls).toHaveLength(2);
    expect(seenUrls[0]).toContain("/by-year/2025/psv/GHCNh_USW00003017_2025.psv");
    expect(seenUrls[1]).toContain("/by-year/2026/psv/GHCNh_USW00003017_2026.psv");
    expect(obs).toHaveLength(2);
    expect(obs[0].at).toBe("2025-12-31T23:53:00.000Z");
    expect(obs[1].at).toBe("2026-01-01T00:53:00.000Z");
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
