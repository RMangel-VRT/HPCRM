// @vitest-environment node
import express from "express";
import request from "supertest";
import { execSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { registerWeatherRoute } from "./weather";
import type { NoaaStation, StationCacheStore } from "../services/noaaWeather";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeApp(fetchImpl: typeof fetch, now = new Date("2026-12-10T16:00:00Z")) {
  const stations: NoaaStation[] = [
    { id: "KNEAR", name: "Near Airport", lat: 39.74, lng: -104.99, distanceMi: 1.3 },
    { id: "KSECOND", name: "Second Airport", lat: 39.8, lng: -104.9, distanceMi: 6.4 },
  ];
  const cache: StationCacheStore = {
    async get() { return { stations, fetchedAt: now }; },
    async set() {},
  };
  const app = express();
  app.use((req, _res, next) => {
    Object.assign(req, {
      isAuthenticated: () => true,
      user: { id: "u1", activeCompanyId: "c1", activeRole: "admin" },
    });
    next();
  });
  registerWeatherRoute(app, {
    noaaOptions: { fetchImpl, cache },
    now: () => now,
  });
  return app;
}

describe("GET /api/weather (NOAA)", () => {
  it("returns the existing response keys plus stationName and stationDistanceMi from the nearest station within ±90 min", async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/KNEAR/")) {
        return jsonResponse({ features: [] }); // no reading at nearest station
      }
      return jsonResponse({
        features: [
          {
            properties: {
              timestamp: "2026-12-10T15:10:00Z",
              temperature: { value: 5, unitCode: "wmoUnit:degC" },
              windSpeed: { value: 16.0934, unitCode: "wmoUnit:km_h-1" },
              windDirection: { value: 270 },
              relativeHumidity: { value: 55 },
              textDescription: "Partly Cloudy",
            },
          },
        ],
      });
    }) as unknown as typeof fetch;

    const app = makeApp(fetchImpl);
    const res = await request(app).get("/api/weather?lat=39.74&lng=-104.99&datetime=2026-12-10T15:00:00Z");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      temperature: 41,
      windSpeed: 10,
      windDirection: 270,
      humidity: 55,
      conditions: "Partly Cloudy",
      recordedAt: "2026-12-10T15:10:00.000Z",
      stationName: "Second Airport",
      stationDistanceMi: 6.4,
    });
  });

  it("refuses future times with 400", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const app = makeApp(fetchImpl, new Date("2026-12-10T16:00:00Z"));
    const res = await request(app).get("/api/weather?lat=39.74&lng=-104.99&datetime=2026-12-10T17:00:00Z");
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("future times");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("returns 422 when no station in the nearest 5 has a reading within ±90 minutes", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ features: [] })) as unknown as typeof fetch;
    const app = makeApp(fetchImpl);
    const res = await request(app).get("/api/weather?lat=39.74&lng=-104.99&datetime=2026-12-10T15:00:00Z");
    expect(res.status).toBe(422);
    expect(res.body.error).toContain("No official weather reading near that time");
  });

  it("has zero references to the legacy weather provider anywhere in artifacts/ or lib/", () => {
    const legacyProvider = ["open", "meteo"].join("-");
    let matches = "";
    try {
      matches = execSync(`rg -i '${legacyProvider}' artifacts/ lib/ --glob '!**/node_modules/**' --glob '!**/dist/**'`, {
        cwd: new URL("../../../..", import.meta.url).pathname,
        encoding: "utf8",
      });
    } catch {
      matches = "";
    }
    expect(matches.trim()).toBe("");
  });
});
