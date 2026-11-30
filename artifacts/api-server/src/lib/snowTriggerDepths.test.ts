import { describe, expect, it } from "vitest";
import { getTableConfig } from "drizzle-orm/pg-core";
import { agreementTerms, insertAgreementTermSchema } from "../../../../lib/db/src/schema/schema";
import type { AgreementTerm } from "@workspace/db";
import { termFieldsSchema, renewSchema } from "./contractCenterService";
import { planChangingRenewal } from "./contractChangingRenewal";
import { planLegacyCopy, type CopyInput } from "./contractCenterCopy";
import { currentCsvTables, auditCsvTables } from "./contractAuditExport";
import { parse } from "csv-parse/sync";
import { customerContractProjector } from "./customerContractSummary";
import { contractQuestionCandidates } from "./contractQuestionFlags";
import { planRenewalImport } from "./contractRenewalPlan";
import { planAuditImport } from "./contractAuditPlan";
import type { AuditData } from "./contractAuditData";

const depths = ["snowWalksInches", "snowDrivesInches"] as const;
const source = {
  id: "term", companyId: "c", agreementId: "a", line: "snow", form: "ours", status: "signed",
  seasonLabel: "2026–27", startDate: "2026-10-01", endDate: "2027-04-30", snowTriggers: "Banks: any accumulation",
  snowWalksInches: 0, snowDrivesInches: 4.5, snowPricing: "time_and_materials",
  snowFlatPriceCents: null, annualPriceCents: null, renewedFromTermId: null, signedAt: null,
  paymentSchedule: "pattern", billingType: "time_and_materials",
} as AgreementTerm;
const data = () => ({
  customers: [{ id: "customer", companyId: "c", name: "Site", status: "active", active: "true" }],
  agreements: [{ id: "a", companyId: "c", customerId: "customer" }], terms: [source],
  termDocs: [], documents: [], contracts: [], amounts: [], services: [], sheets: [], card: [], billing: [],
  rates: [], scope: [], contacts: [], history: [], legacySources: [],
} as unknown as AuditData);

describe("contract snow trigger depths", () => {
  for (const key of depths) {
    it.each([0, 0.1, 2, 48, null])(`accepts ${key} = %s in every validator`, value => {
      expect(termFieldsSchema.partial().parse({ [key]: value })[key]).toBe(value);
      expect(insertAgreementTermSchema.shape[key].parse(value)).toBe(value);
    });
    it.each([-1, 49, Infinity, NaN, "2"])(`rejects invalid ${key} = %s`, value => {
      expect(termFieldsSchema.partial().safeParse({ [key]: value }).success).toBe(false);
      expect(insertAgreementTermSchema.shape[key].safeParse(value).success).toBe(false);
    });
    it(`normalizes blank ${key} and leaves omitted keys alone`, () => {
      expect(termFieldsSchema.partial().parse({ [key]: "" })).toEqual({ [key]: null });
      expect(insertAgreementTermSchema.shape[key].parse("")).toBeNull();
      expect(termFieldsSchema.partial().parse({})).not.toHaveProperty(key);
    });
  }
  it("declares both bounded nullable numeric(4,1) columns", () => {
    const config = getTableConfig(agreementTerms);
    for (const key of depths) {
      expect(agreementTerms[key].getSQLType()).toBe("numeric(4, 1)");
      expect(agreementTerms[key].notNull).toBe(false);
    }
    expect(config.checks.map(c => c.name)).toEqual(expect.arrayContaining([
      "agreement_terms_snow_walks_inches_check", "agreement_terms_snow_drives_inches_check",
    ]));
  });
  it("carries zero, decimal and missing depths through every renewal year", () => {
    for (const walks of [0, 48, null]) {
      const plan = planChangingRenewal({ ...source, snowWalksInches: walks }, [], [], [], [],
        renewSchema.parse({ increasePct: 0, roundTo: "dollar", laterYearPcts: [0, 0] }));
      expect(plan.years).toHaveLength(3);
      for (const year of plan.years) expect(year).toMatchObject({
        snowTriggers: source.snowTriggers, snowWalksInches: walks, snowDrivesInches: 4.5,
      });
    }
  });
  it("clears copied legacy wording and both depths without inferring defaults", () => {
    const input = {
      companyId: "c", customers: [{ id: "customer", companyId: "c", name: "Site" }],
      contracts: [{ id: "old", companyId: "c", customerId: "customer", serviceType: "Snow",
        status: "active", startDate: new Date("2026-10-01"), endDate: new Date("2027-04-30"),
        snowTriggers: "ignored", snowWalksInches: 2, snowDrivesInches: 4 }],
      services: [], monthlyAmounts: [], documents: [], history: [], servicePlans: [],
      rateSheets: [], managementCompanies: [], legacySources: [], rateCard: [],
    } as unknown as CopyInput;
    const plan = planLegacyCopy(input);
    expect(plan.report.failures).toEqual([]);
    expect(plan.customers[0].agreements[0].terms[0].term).toMatchObject({
      snowTriggers: null, snowWalksInches: null, snowDrivesInches: null,
    });
  });
  it("exports adjacent depth columns in current and audit archives, preserving zero and null", () => {
    for (const walks of [0, null]) {
      const d = data(); d.terms = [{ ...source, snowWalksInches: walks }];
      for (const text of [currentCsvTables(d)["contracts.csv"], currentCsvTables(d)["contract_center.csv"],
        auditCsvTables(d, ["customer"]).tables["contract_center.csv"]]) {
        const header = text.split("\r\n")[0].split(",");
        expect(header.slice(header.indexOf("snow_triggers"), header.indexOf("snow_triggers") + 3))
          .toEqual(["snow_triggers", "snow_walks_inches", "snow_drives_inches"]);
        expect(parse(text, { columns: true })[0]).toMatchObject({
          snow_triggers: source.snowTriggers, snow_walks_inches: walks === null ? "" : "0", snow_drives_inches: "4.5",
        });
      }
    }
  });
  it("round-trips exported contract depths and carries them through CSV renewals", () => {
    const d = data();
    const rows = parse(currentCsvTables(d)["contracts.csv"], { columns: true });
    const files = { filename: "test.csv", errors: [], tables: { "contracts.csv": rows.map((values: Record<string, string>) =>
      ({ file: "contracts.csv", row: 2, values })) } };
    const imported = planAuditImport(files, d);
    expect(imported.errors).toEqual([]);
    expect(imported.customers[0].agreements[0].terms[0].values).toMatchObject({ snowWalksInches: 0, snowDrivesInches: 4.5 });
    const renewal = planRenewalImport({ filename: "renewals.csv", errors: [], tables: { "renewals.csv": [{
      file: "renewals.csv", row: 2, values: { contract_ref: "new", renews_term_id: source.id,
        start_date: "2027-05-01", end_date: "2028-04-30", status: "draft" },
    }] } }, d);
    expect(renewal.errors).toEqual([]);
    expect(renewal.customers[0].terms[0].values).toMatchObject({
      snowTriggers: source.snowTriggers, snowWalksInches: 0, snowDrivesInches: 4.5,
    });
  });
  it("projects depths, but missing depths alone never raise contract questions", () => {
    const d = data();
    d.terms = [{ ...source, snowWalksInches: null, snowDrivesInches: null }];
    const projection = { ...d, documents: d.termDocs };
    const summary = customerContractProjector(projection, "2026-11-30")("customer");
    expect(summary?.current[0]).toMatchObject({ snowWalksInches: null, snowDrivesInches: null });
    const questions = contractQuestionCandidates(projection, "2026-11-30");
    expect([...questions.keys()].some(key => key.startsWith("snow-triggers:"))).toBe(false);
    d.terms[0].snowTriggers = "";
    expect([...contractQuestionCandidates(projection, "2026-11-30").keys()].some(key => key.startsWith("snow-triggers:"))).toBe(true);
  });
});
