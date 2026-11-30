import { describe, expect, it } from "vitest";
import { DEFAULT_SNOW_TRIGGERS } from "./ScopeEditor";
import { generatedSnowTriggers, withSnowDepth } from "./snowTriggerDepths";
import { newDraft, createBody, stepProblems } from "./newContractDraft";
import { buildFieldPatch } from "./contractSave";
import { insertAgreementTermSchema } from "@/shared/schema";

describe("snow trigger numeric draft rules", () => {
  const draft = () => ({ ...newDraft("2026-11-30"), line: "snow" as const, form: "ours" as const });
  it("matches the exact default and keeps rewriting its own generated wording", () => {
    expect(generatedSnowTriggers(2, 4)).toBe(DEFAULT_SNOW_TRIGGERS);
    const d = withSnowDepth(withSnowDepth(draft(), "snowWalksInches", "2"), "snowDrivesInches", "4");
    expect(d.snowTriggers).toBe(DEFAULT_SNOW_TRIGGERS);
    expect(withSnowDepth(d, "snowWalksInches", "3").snowTriggers)
      .toBe("Three inches (3”) on sidewalks and steps & Four inches (4”) on streets and drives");
  });
  it("never overwrites manually edited wording, even if restored to the default", () => {
    for (const snowTriggers of ["By request only", DEFAULT_SNOW_TRIGGERS]) {
      expect(withSnowDepth({ ...draft(), snowTriggers, snowTriggersEdited: true }, "snowWalksInches", "3").snowTriggers)
        .toBe(snowTriggers);
    }
    expect(withSnowDepth({ ...draft(), snowTriggers: "Restored older custom draft" }, "snowDrivesInches", "4").snowTriggers)
      .toBe("Restored older custom draft");
    expect(withSnowDepth({ ...draft(), snowTriggers: "" }, "snowDrivesInches", "4").snowTriggers).toBe("");
  });
  it("never rewrites their form", () => {
    expect(withSnowDepth({ ...draft(), form: "theirs" }, "snowWalksInches", "3").snowTriggers).toBe(DEFAULT_SNOW_TRIGGERS);
  });
  it("supports zero, decimals, blank and maximum; invalid depths cannot rewrite wording", () => {
    expect(withSnowDepth(draft(), "snowWalksInches", "0").snowTriggers).toBe("Any accumulation (0”) on sidewalks and steps");
    expect(generatedSnowTriggers(null, 48)).toBe("Forty-eight inches (48”) on streets and drives");
    expect(generatedSnowTriggers(2.5, null)).toBe("2.5 inches (2.5”) on sidewalks and steps");
    expect(withSnowDepth(draft(), "snowWalksInches", "").snowTriggers).toBe("");
    for (const raw of ["-1", "49"]) {
      const d = withSnowDepth(draft(), "snowWalksInches", raw);
      expect(d.snowTriggers).toBe(DEFAULT_SNOW_TRIGGERS);
      expect(stepProblems(d, 2).length).toBeGreaterThan(0);
    }
  });
  it("sends creation depths without dropping zero and clears blank inputs to null", () => {
    expect(createBody({ ...draft(), snowWalksInches: "0", snowDrivesInches: "" }).term)
      .toMatchObject({ snowWalksInches: 0, snowDrivesInches: null });
  });
  it("only patches changed depths, including explicit clears", () => {
    const term = { snowWalksInches: 0, snowDrivesInches: 4, snowPricing: "time_and_materials", snowFlatPriceCents: null };
    expect(buildFieldPatch({}, term).patch).toEqual({});
    expect(buildFieldPatch({ snowWalksInches: "0" }, term).patch).toEqual({});
    expect(buildFieldPatch({ snowDrivesInches: "" }, term).patch).toEqual({ snowDrivesInches: null });
    expect(buildFieldPatch({ snowWalksInches: "48" }, term).patch).toEqual({ snowWalksInches: 48 });
    expect(buildFieldPatch({ snowDrivesInches: "49" }, term).problems).toHaveLength(1);
  });
  it("uses the same frontend insert bounds and blank normalization", () => {
    for (const key of ["snowWalksInches", "snowDrivesInches"] as const) {
      const schema = insertAgreementTermSchema.innerType().shape[key];
      expect(schema.parse("")).toBeNull();
      for (const n of [0, 48, null]) expect(schema.parse(n)).toBe(n);
      for (const n of [-1, 49]) expect(schema.safeParse(n).success).toBe(false);
    }
  });
});
