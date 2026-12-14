// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import type { SnowStormWeather } from "@workspace/api-client-react";
import i18n from "@/i18n";
import { queryClient } from "@/lib/queryClient";
import { StormSummaryBox } from "../StormSummaryBox";

function renderBox(weather: SnowStormWeather, weatherRunning = false) {
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <StormSummaryBox
          customerId={weather.customerId}
          weather={weather}
          busy={false}
          weatherRunning={weatherRunning}
          onSave={vi.fn()}
        />
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

describe("SB4b StormSummaryBox source line and ACIS warning suppression", () => {
  it("renders observer count, radius, range, and dropped outlier in the source line", () => {
    const weather: SnowStormWeather = {
      id: "w-1",
      companyId: "c-1",
      snowEventId: "e-1",
      customerId: "cust-aspen",
      lat: 39.71,
      lng: -104.84,
      obsStationId: "KBKF",
      obsStationName: "Buckley Space Force Base",
      obsDistanceMi: 4.2,
      snowStationId: "CO-AR-2",
      snowStationName: "AURORA 2.1 W",
      snowDistanceMi: 5,
      snowfallIn: 4.4,
      snowfallLowIn: 2.7,
      snowfallHighIn: 5.0,
      snowfallObserverCount: 4,
      snowfallFlags: ['dropped:Aurora 0.7 WSW 0.6"'],
      snowfallStatus: "reported",
      snowStartedAt: "2026-12-06T00:00:00.000Z",
      snowEndedAt: "2026-12-06T19:00:00.000Z",
      lowTempF: 18,
      peakGustMph: 22,
      refreeze: true,
      summaryText: 'Official snowfall reports in the area ranged from about 2.7" to 5".',
      generatedSummaryText: 'Official snowfall reports in the area ranged from about 2.7" to 5".',
      summaryEdited: false,
      weatherUpdatedAfterEdit: false,
      errorCode: null,
      errorMessage: null,
      fetchedAt: "2026-12-14T15:00:00.000Z",
    };

    renderBox(weather);
    const sources = screen.getByTestId("text-weather-sources-cust-aspen");
    expect(sources.textContent).toContain("4 observers within 5 mi");
    expect(sources.textContent).toContain('2.7–5"');
    expect(sources.textContent).toContain('dropped: Aurora 0.7 WSW 0.6"');
  });

  it("suppresses per-property amber errorMessage when acis_failed is handled at the storm level", () => {
    const weather: SnowStormWeather = {
      id: "w-2",
      companyId: "c-1",
      snowEventId: "e-1",
      customerId: "cust-chestnut",
      lat: 39.62,
      lng: -105.01,
      obsStationId: "KAPA",
      obsStationName: "Centennial Airport",
      obsDistanceMi: 6.1,
      snowStationId: null,
      snowStationName: null,
      snowDistanceMi: null,
      snowfallIn: null,
      snowfallLowIn: null,
      snowfallHighIn: null,
      snowfallObserverCount: null,
      snowfallFlags: ["acis_failed"],
      snowfallStatus: "none_nearby",
      snowStartedAt: "2026-12-06T00:00:00.000Z",
      snowEndedAt: "2026-12-06T19:00:00.000Z",
      lowTempF: 20,
      peakGustMph: 18,
      refreeze: false,
      summaryText: "No official snowfall report was available within 10 miles.",
      generatedSummaryText: "No official snowfall report was available within 10 miles.",
      summaryEdited: false,
      weatherUpdatedAfterEdit: false,
      errorCode: null,
      errorMessage: "ACIS MultiStnData lookup failed (503)",
      fetchedAt: "2026-12-14T15:00:00.000Z",
    };

    renderBox(weather);
    expect(screen.queryByTestId("text-weather-warning-cust-chestnut")).toBeNull();
    expect(screen.queryByTestId("badge-weather-error-cust-chestnut")).toBeNull();
  });
});
