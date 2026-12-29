// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { afterAll, describe, expect, it } from "vitest";
import { SNOWFALL_BANDS, type SnowGuideDetailDto, type SnowGuideStandard } from "../../../../../lib/db/src/snowGuideContracts";
import { buildSnowCustomerSheet, snowSheetRange } from "../snowCustomerSheet";
import { closeDocumentBrowser, renderDocumentPdf } from "./render";
import { snowCustomerSheetHtml } from "./snowCustomerSheet";

const output = resolve("../../generated-artifacts/SG4");
afterAll(closeDocumentBrowser);

const FOOTNOTE = "These are estimates for budgeting, not fixed prices or a limit on charges. Your contract's rates and terms apply, and you are billed for the work performed. A storm can cost more or less than shown.";
const standard = (level: "light" | "full", band: typeof SNOWFALL_BANDS[number], quantity: number, source: "history" | "manual" = "history"): SnowGuideStandard =>
  ({ level, band, measure: "hand", quantity, source, stormsUsed: source === "history" ? 4 : null });
function detail(standards: SnowGuideStandard[], name = "Legends at Hunter's Glen"): SnowGuideDetailDto {
  return {
    season: { id: "s", name: "2026-27" }, asOf: "2026-12-01", customer: { id: "c", name }, billingBasis: "time_and_materials",
    contract: { agreementId: "a", termId: "t", label: "2026-27 Snow" }, rates: [{ rateKey: "rate_hand_shovel", label: "Hand", priceCents: 7500 }],
    storms: Array.from({ length: 14 }, (_, i) => ({ customerId: "c", source: "crm" as const, stormDate: `2025-12-${i + 10}`,
      snowfallIn: 3, quantities: {}, amountCents: 0, invoiceNumbers: [] })),
    guide: { lightMaxHandHours: null, approvedAt: "2026-11-01T00:00:00Z", approvedByName: "Randy", standards },
    previous: null, sheetBlock: null,
  };
}
const fullStandards = SNOWFALL_BANDS.flatMap((band, i) => [standard("light", band, 4 + i * 3), standard("full", band, 10 + i * 12)]);
const model = (standards = fullStandards, name?: string) => buildSnowCustomerSheet(detail(standards, name), "100 Synthetic Way, Test, CO 80000", 20);

describe("SG4 customer sheet", () => {
  it("rounds to $25 under $1,000 and to $50 from $1,000, halves up", () => {
    // $990 is under $1,000: $792 and $1,188 go to the nearest $25.
    expect(snowSheetRange(99_000, 20)).toEqual({ lowCents: 80_000, highCents: 120_000 });
    expect(snowSheetRange(99_999, 20)).toEqual({ lowCents: 80_000, highCents: 120_000 });
    // $1,000 exactly uses $50.
    expect(snowSheetRange(100_000, 20)).toEqual({ lowCents: 80_000, highCents: 120_000 });
    expect(snowSheetRange(91_000, 20)).toEqual({ lowCents: 72_500, highCents: 110_000 });
    expect(snowSheetRange(101_000, 20)).toEqual({ lowCents: 80_000, highCents: 120_000 });
    expect(snowSheetRange(104_000, 20)).toEqual({ lowCents: 85_000, highCents: 125_000 });
    // Exact halves: $375 / 2 = $187.50 and $562.50.
    expect(snowSheetRange(37_500, 50)).toEqual({ lowCents: 20_000, highCents: 57_500 });
  });

  it("claims a storm count only when every standard came from history", () => {
    expect(snowCustomerSheetHtml(model())).toContain("based on 14 past storms we serviced there.");
    const byHand = model([...fullStandards.slice(1), standard("light", "under_2", 4, "manual")]);
    expect(byHand.storms).toBeNull();
    expect(snowCustomerSheetHtml(byHand)).toContain("These are typical costs for one storm at your property.</p>");
  });

  it("leaves out an empty light column, says Varies for an empty cell, and escapes text", () => {
    const gaps = model([standard("full", "2_4", 44), standard("light", "4_6", 0)], `<script>"Tom & Jerry's"</script>`);
    expect(gaps.light).toBeNull();
    const html = snowCustomerSheetHtml({ ...gaps, address: "<b>1 Main</b>", season: "<i>26</i>" });
    expect(html).not.toContain("Light visit");
    expect(html.match(/<td>Varies<\/td>/g)).toHaveLength(3);
    expect(html).toContain("$2,650 – $3,950");
    expect(html).toContain("&lt;script&gt;&quot;Tom &amp; Jerry&#39;s&quot;&lt;/script&gt;");
    expect(html).toContain("&lt;b&gt;1 Main&lt;/b&gt;");
    expect(html).toContain("&lt;i&gt;26&lt;/i&gt;");
    expect(html).not.toMatch(/<script|<b>|<i>/);
    expect(model([standard("light", "2_4", 4)]).light).not.toBeNull();
  });

  it("shows no hours or rates", () => {
    expect(snowCustomerSheetHtml(model()).split("</style>").at(-1)).not.toMatch(/\$75\b|per hour|\/hr|person-hours/i);
  });

  it("renders one Letter page, full, with gaps, and with a very long property name", async () => {
    mkdirSync(output, { recursive: true });
    const longName = `The Residences and Townhomes at ${"Hunter's Glen Meadows ".repeat(8)}Owners Association`.slice(0, 200);
    const cases = {
      full: model(),
      gaps: model([standard("full", "2_4", 44), standard("full", "4_6", 60, "manual")]),
      "long-name": buildSnowCustomerSheet(detail(fullStandards, longName), `${"Longest Synthetic Parkway ".repeat(6)}, Highlands Ranch, CO 80000`, 20),
      "unbroken-name": model(fullStandards, "W".repeat(200)),
    };
    for (const [name, value] of Object.entries(cases)) {
      const bytes = await renderDocumentPdf({ html: snowCustomerSheetHtml(value), footerLabel: `Snow Storm Guide · ${value.season}`, shortHeaderNumber: value.season });
      writeFileSync(`${output}/${name}.pdf`, bytes);
      execFileSync("pdftoppm", ["-scale-to", "1400", "-png", "-singlefile", `${output}/${name}.pdf`, `${output}/${name}`]);
      const pdf = await PDFDocument.load(bytes);
      expect(pdf.getPageCount(), name).toBe(1);
      expect(pdf.getPages()[0].getSize()).toEqual({ width: 612, height: 792 });
      const text = execFileSync("pdftotext", ["-layout", "-", "-"], { input: bytes }).toString().replace(/\s+/g, " ");
      expect(text, name).toContain("What to expect this winter");
      expect(text, name).toContain(FOOTNOTE);
      expect(text, name).toContain("Page 1 of 1");
    }
  }, 90000);
});
