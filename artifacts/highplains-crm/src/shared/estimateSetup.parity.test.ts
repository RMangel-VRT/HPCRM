import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { QUICK_ITEM_KINDS, QUICK_ITEM_UNITS, UMBRELLA_KEYS, QBO_ITEM_KEYS, createQuickItemSchema, patchQuickItemSchema } from "./estimateSetup";
import { ESTIMATE_POSTING_KEYS, POSTING_KEYS } from "../../../../lib/db/src/revenueGrid";
import { LINE_TINT } from "../lib/estimateBuilder";

describe("services catalog shared contracts", () => {
  it("keeps kinds, units and posting grid keys in sync with database contracts", () => {
    const source = readFileSync(new URL("../../../../lib/db/src/schema/estimateSetup.ts", import.meta.url), "utf8");
    const kindMatch = source.match(/export const QUICK_ITEM_KINDS = (\[[^\n]+?\]) as const/);
    expect(kindMatch, "QUICK_ITEM_KINDS").not.toBeNull();
    expect(JSON.parse(kindMatch![1])).toEqual(QUICK_ITEM_KINDS);
    expect(source).toContain("export const UMBRELLA_KEYS = ESTIMATE_POSTING_KEYS");
    expect(source).toContain("export const QBO_ITEM_KEYS = POSTING_KEYS");
    expect(UMBRELLA_KEYS).toEqual(ESTIMATE_POSTING_KEYS);
    expect(UMBRELLA_KEYS).toHaveLength(13);
    expect(QBO_ITEM_KEYS).toEqual(POSTING_KEYS);
    expect(QBO_ITEM_KEYS).toHaveLength(19);
    expect(source).toContain("export const QUICK_ITEM_UNITS = ESTIMATE_UNITS");
    expect(QUICK_ITEM_UNITS).toHaveLength(14);
  });
  it("requires category on service creation, rejects it on other kinds and leaves server defaults omitted", () => {
    const service = { kind: "service", label: "Aeration", serviceCategoryId: "cat" };
    expect(createQuickItemSchema.parse(service)).toEqual({ ...service, isActive: true, sortOrder: 0 });
    expect(createQuickItemSchema.safeParse({ kind: "service", label: "No category" }).success).toBe(false);
    expect(createQuickItemSchema.safeParse({ ...service, kind: "fee" }).success).toBe(false);
    expect(createQuickItemSchema.parse({ ...service, defaultUnit: "FLAT", umbrellaKey: "plants" })).toMatchObject({ defaultUnit: "FLAT", umbrellaKey: "plants" });
    expect(patchQuickItemSchema.parse({ label: "Rename" })).toEqual({ label: "Rename" });
    expect(patchQuickItemSchema.parse({ serviceCategoryId: null })).toEqual({ serviceCategoryId: null });
  });
  it("gives service text a distinct tint with at least 4.5:1 contrast on white", () => {
    const [h, s, l] = LINE_TINT.service.match(/[\d.]+/g)!.map(Number);
    const sat = s / 100, light = l / 100;
    const a = sat * Math.min(light, 1 - light);
    const f = (n: number) => {
      const k = (n + h / 30) % 12;
      const c = light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    const luminance = 0.2126 * f(0) + 0.7152 * f(8) + 0.0722 * f(4);
    expect(1.05 / (luminance + 0.05)).toBeGreaterThanOrEqual(4.5);
    expect(new Set(Object.values(LINE_TINT)).size).toBe(8);
  });
});
