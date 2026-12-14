import type { Express, RequestHandler } from "express";
import type { UserWithContext } from "../auth";
import { storage } from "../storage";
import { resolveCustomerWeatherLocation, WeatherLocationError } from "../lib/weatherLocation";
import {
  fetchPointWeatherReading,
  type NoaaFetchOptions,
  type StationCacheStore,
} from "../services/noaaWeather";

export interface WeatherRouteDependencies {
  getCustomerById?: typeof storage.getCustomerById;
  updateCustomer?: typeof storage.updateCustomer;
  fetchReading?: typeof fetchPointWeatherReading;
  noaaOptions?: NoaaFetchOptions & { cache?: StationCacheStore | null };
  now?: () => Date;
}

export function createWeatherHandler(deps: WeatherRouteDependencies = {}): RequestHandler {
  const getCustomerById = deps.getCustomerById ?? ((id, companyId) => storage.getCustomerById(id, companyId));
  const updateCustomer = deps.updateCustomer ?? ((id, companyId, data) => storage.updateCustomer(id, companyId, data));
  const fetchReading = deps.fetchReading ?? fetchPointWeatherReading;
  const nowFn = deps.now ?? (() => new Date());

  return async (req, res): Promise<void> => {
    if (!req.isAuthenticated()) {
      res.status(401).send("Not authenticated");
      return;
    }
    const { lat, lng, customerId, datetime } = req.query as {
      lat?: string;
      lng?: string;
      customerId?: string;
      datetime?: string;
    };

    const user = req.user as UserWithContext;
    const customer = customerId
      ? await getCustomerById(customerId, user.activeCompanyId)
      : undefined;
    if (customerId && !customer) {
      res.status(404).json({ error: "Property customer not found" });
      return;
    }

    const requestedLat = lat != null ? Number(lat) : NaN;
    const requestedLng = lng != null ? Number(lng) : NaN;
    let coordinates = Number.isFinite(requestedLat) && Number.isFinite(requestedLng)
      ? { lat: requestedLat, lng: requestedLng }
      : null;

    if (customer) {
      try {
        coordinates = await resolveCustomerWeatherLocation({
          customer,
          requestedCoordinates: coordinates,
          mapboxToken: process.env.MAPBOX_PUBLIC_KEY,
          persistCoordinates: async ({ lat: resolvedLat, lng: resolvedLng }) => {
            await updateCustomer(customer.id, user.activeCompanyId, {
              locationLat: resolvedLat,
              locationLng: resolvedLng,
            });
          },
        });
      } catch (error) {
        if (error instanceof WeatherLocationError) {
          res.status(error.status).json({ error: error.message });
          return;
        }
        req.log?.error({ error, customerId }, "Mapbox property geocoding error");
        res.status(502).json({ error: "Property location lookup is temporarily unavailable. Please try again." });
        return;
      }
    }

    if (!coordinates) {
      res.status(400).json({ error: "A property customer or valid coordinates are required to fetch weather." });
      return;
    }
    const { lat: latitude, lng: longitude } = coordinates;

    try {
      const now = nowFn();
      const targetDate = datetime ? new Date(datetime) : now;
      if (isNaN(targetDate.getTime())) {
        res.status(400).json({ error: "Invalid datetime" });
        return;
      }

      if (datetime && targetDate.getTime() > now.getTime()) {
        res.status(400).json({ error: "Weather for future times isn't available" });
        return;
      }

      const reading = await fetchReading(latitude, longitude, targetDate, {
        ...deps.noaaOptions,
        now,
      });
      if (!reading) {
        res.status(422).json({ error: "No official weather reading near that time" });
        return;
      }

      res.json(reading);
    } catch (error) {
      req.log?.error({ error }, "NOAA weather fetch error");
      res.status(502).json({ error: "Weather service unavailable" });
    }
  };
}

export function registerWeatherRoute(app: Express, deps: WeatherRouteDependencies = {}): void {
  app.get("/api/weather", createWeatherHandler(deps));
}
