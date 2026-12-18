import { describe, it, expect, vi, beforeEach } from "vitest";
import { settingsPagesFor } from "../../../../lib/db/src/settingsPages";
import { readFileSync } from "node:fs";

const mockApiRequest = vi.fn();

vi.mock("@/lib/queryClient", () => ({
  apiRequest: mockApiRequest,
  queryClient: { invalidateQueries: vi.fn() },
}));

const { qboConnectMutationFn } = await import("./qboApi");

describe("qboConnectMutationFn", () => {
  beforeEach(() => {
    mockApiRequest.mockReset();
  });

  it("parses the JSON response body and returns authorizeUrl", async () => {
    const authorizeUrl = "https://appcenter.intuit.com/connect/oauth2?...";
    mockApiRequest.mockResolvedValue({
      json: async () => ({ authorizeUrl }),
    });

    const result = await qboConnectMutationFn();

    expect(mockApiRequest).toHaveBeenCalledWith("POST", "/api/qbo/connect");
    expect(result.authorizeUrl).toBe(authorizeUrl);
  });

  it("returns the parsed body object rather than the raw Response", async () => {
    const authorizeUrl = "https://appcenter.intuit.com/connect/oauth2?...";
    const fakeResponse = {
      json: async () => ({ authorizeUrl }),
    };
    mockApiRequest.mockResolvedValue(fakeResponse);

    const result = await qboConnectMutationFn();

    expect(result).not.toBe(fakeResponse);
    expect(result.authorizeUrl).toBeDefined();
    expect(typeof result.authorizeUrl).toBe("string");
  });
  it("lists both real QuickBooks settings pages together in the Settings registry", () => {
    const groups = settingsPagesFor({ activeRole: "admin" });
    const integrations = groups.find(group => group.pages.some(page => page.key === "billing"));
    expect(integrations?.key).toBe("integrations");
    expect(integrations?.pages.map(page => page.key)).toEqual(["billing", "qbo-customers"]);
    // Office sees QuickBooks invoicing view-only since S2; crew roles still do not.
    expect(settingsPagesFor({ activeRole: "office" }).flatMap(group => group.pages).some(page => page.key === "billing")).toBe(true);
    expect(settingsPagesFor({ activeRole: "field" }).flatMap(group => group.pages).some(page => page.key === "billing")).toBe(false);
    const page = readFileSync(new URL("./QboCustomerMapping.tsx", import.meta.url), "utf8");
    expect(page).not.toContain("SettingsRailLayout");
    expect(page).not.toContain("useSetBreadcrumbs");
  });
});
