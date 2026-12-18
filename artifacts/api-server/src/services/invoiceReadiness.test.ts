import { describe, expect, it, vi } from "vitest";
import { customers, qboConnections, qboCustomerCache, qboCustomerReviews, qboItemCache, qboUmbrellaItems } from "@workspace/db";

vi.mock("./qboClient", () => ({ isQboWriteEnabled: vi.fn(async () => true) }));
vi.mock("./invoiceRecipients", () => ({
  loadInvoiceRecipients: vi.fn(async () => new Map([["cust-1", { defaultTo: ["billing@example.com"] }]])),
}));

import { extendInvoiceReadiness, invoiceQboContext } from "./invoiceReadiness";

function makeTx(tables: Map<unknown, unknown[]>) {
  return {
    select: () => ({
      from: (table: unknown) => ({
        where: async () => tables.get(table) ?? [],
      }),
    }),
  } as unknown as Parameters<typeof invoiceQboContext>[0];
}

const baseReadiness = { ready: true, problems: [], warnings: [] };

describe("invoiceQboContext plants fallback & readiness", () => {
  const syncedAt = new Date("2026-12-01T00:00:00Z");

  function ctxTables(bindings: Array<{ key: string; qboItemId: string | null; qboSyncedAt: Date | null }>, cache: Array<{ qboId: string; active: boolean; type: string }>) {
    return new Map<unknown, unknown[]>([
      [customers, [{ id: "cust-1", companyId: "co-1", qboCustomerId: "qbo-cust-1", qboSyncState: "in_sync" }]],
      [qboConnections, [{ companyId: "co-1", status: "connected", customerBaselineAt: syncedAt }]],
      [qboUmbrellaItems, bindings],
      [qboItemCache, cache],
      [qboCustomerReviews, []],
      [qboCustomerCache, [{ active: true }]],
    ]);
  }

  it("falls back items.plants to landscape_materials when plants is unlinked", async () => {
    const tx = makeTx(ctxTables(
      [
        { key: "plants", qboItemId: null, qboSyncedAt: null },
        { key: "landscape_materials", qboItemId: "lm-qbo-id", qboSyncedAt: syncedAt },
      ],
      [{ qboId: "lm-qbo-id", active: true, type: "NonInventory" }],
    ));
    const ctx = await invoiceQboContext(tx, "co-1", "cust-1");
    expect(ctx.items.plants).toBe("lm-qbo-id");
    expect(extendInvoiceReadiness(baseReadiness, ["plants"], ctx).ready).toBe(true);
  });

  it("uses plants own binding when linked and usable", async () => {
    const tx = makeTx(ctxTables(
      [
        { key: "plants", qboItemId: "plants-qbo-id", qboSyncedAt: syncedAt },
        { key: "landscape_materials", qboItemId: "lm-qbo-id", qboSyncedAt: syncedAt },
      ],
      [
        { qboId: "plants-qbo-id", active: true, type: "NonInventory" },
        { qboId: "lm-qbo-id", active: true, type: "NonInventory" },
      ],
    ));
    const ctx = await invoiceQboContext(tx, "co-1", "cust-1");
    expect(ctx.items.plants).toBe("plants-qbo-id");
    expect(extendInvoiceReadiness(baseReadiness, ["plants"], ctx).ready).toBe(true);
  });

  it("reports CATEGORY_NOT_LINKED for plants when neither plants nor landscape_materials is linked", async () => {
    const tx = makeTx(ctxTables(
      [
        { key: "plants", qboItemId: null, qboSyncedAt: null },
        { key: "landscape_materials", qboItemId: null, qboSyncedAt: null },
      ],
      [],
    ));
    const ctx = await invoiceQboContext(tx, "co-1", "cust-1");
    expect(ctx.items.plants).toBeUndefined();
    const readiness = extendInvoiceReadiness(baseReadiness, ["plants"], ctx);
    expect(readiness.ready).toBe(false);
    expect(readiness.problems).toContainEqual({ code: "CATEGORY_NOT_LINKED", categories: ["plants"] });
  });
});
