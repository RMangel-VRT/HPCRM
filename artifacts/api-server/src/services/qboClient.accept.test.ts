import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../db", () => ({ db: { select: () => ({ from: () => ({ where: async () => [{
  companyId: "fixture", status: "connected", realmId: "fixture-realm", environment: "sandbox",
  tokenExpiresAt: new Date("2099-01-01"), accessTokenEnc: "fixture-only",
}] }) }) } }));
vi.mock("./qboCrypto", () => ({ decryptToken: () => "fixture-only", encryptToken: () => "fixture-only" }));
import { qboRequest } from "./qboClient";

afterEach(() => vi.unstubAllGlobals());
describe("QuickBooks binary reads do not change existing JSON callers", () => {
  it("keeps application/json as the default with existing five-argument calls", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response('{"QueryResponse":{}}', { headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetcher);
    expect(await (await qboRequest("fixture", "GET", "/query?query=fixture", undefined,
      { realmId: "fixture-realm", environment: "sandbox" })).json()).toEqual({ QueryResponse: {} });
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ headers: { Accept: "application/json" } });
  });
  it("requests and preserves QuickBooks PDF bytes only when explicitly selected", async () => {
    const bytes = Buffer.from("%PDF-1.7\nfixture\nbinary\x00");
    const fetcher = vi.fn<typeof fetch>(async () => new Response(bytes, { headers: { "Content-Type": "application/pdf" } }));
    vi.stubGlobal("fetch", fetcher);
    const response = await qboRequest("fixture", "GET", "/invoice/123/pdf", undefined,
      { realmId: "fixture-realm", environment: "sandbox" }, { accept: "application/pdf" });
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ headers: { Accept: "application/pdf" } });
  });
});
