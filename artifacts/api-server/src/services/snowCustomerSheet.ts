/**
 * SG4: "What to expect this winter". Made fresh from the approved guide and current
 * contract rates; nothing is stored and nothing here touches a bill.
 */
import { and, eq } from "drizzle-orm";
import { customers } from "@workspace/db";
import {
  SNOWFALL_BANDS, cellQuantities, priceGuide, type SnowServiceLevel, type SnowSheetBlock, type SnowfallBand,
  type SnowGuideDetailDto,
} from "../../../../lib/db/src/snowGuideContracts";
import { db } from "../db";
import type { SnowCustomerSheetModel, SnowSheetRange } from "./documents/snowCustomerSheet";
import { readSnowBillingSettings } from "./snowBilling";
import { readSnowGuide } from "./snowGuides";
import { SnowError } from "./snowTeams";

const BLOCK_MESSAGES: Record<SnowSheetBlock, string> = {
  no_contract: "The customer sheet isn't available: this property has no snow contract in this season.",
  flat_rate: "The customer sheet isn't available: this property's snow contract is flat rate, not time and materials.",
  not_approved: "The customer sheet isn't available until this season's storm guide is approved.",
  no_price: "The customer sheet isn't available: no part of the guide has a price. Check the contract's rates.",
};

/** Guide price minus and plus the tolerance, to the nearest $25 under $1,000 and $50 otherwise. */
export function snowSheetRange(cents: number, tolerancePct: number): SnowSheetRange {
  const step = cents < 100_000 ? 2_500 : 5_000;
  // Multiply before dividing so exact halves round up.
  const round = (percent: number) => Math.round((cents * percent) / (100 * step)) * step;
  return { lowCents: round(100 - tolerancePct), highCents: round(100 + tolerancePct) };
}

export function buildSnowCustomerSheet(detail: SnowGuideDetailDto, address: string, tolerancePct: number): SnowCustomerSheetModel {
  const standards = detail.guide?.standards ?? [];
  const ranges = (level: SnowServiceLevel) => Object.fromEntries(SNOWFALL_BANDS.map(band => {
    const { cents } = priceGuide(cellQuantities(standards, level, band), detail.rates, detail.asOf);
    return [band, cents == null ? null : snowSheetRange(cents, tolerancePct)];
  })) as Record<SnowfallBand, SnowSheetRange | null>;
  const light = ranges("light");
  const byHand = standards.some(s => s.source === "manual");
  return {
    season: detail.season.name, customerName: detail.customer.name, address,
    storms: byHand || !detail.storms.length ? null : detail.storms.length,
    light: Object.values(light).some(Boolean) ? light : null,
    full: ranges("full"),
  };
}

export async function readSnowCustomerSheet(companyId: string, seasonId: string, customerId: string): Promise<SnowCustomerSheetModel> {
  const [detail, settings] = await Promise.all([
    readSnowGuide(companyId, seasonId, customerId),
    readSnowBillingSettings(companyId),
  ]);
  if (detail.sheetBlock) throw new SnowError(409, BLOCK_MESSAGES[detail.sheetBlock]);
  const [customer] = await db.select({ street: customers.street, city: customers.city, state: customers.state, zip: customers.zip })
    .from(customers).where(and(eq(customers.companyId, companyId), eq(customers.id, customerId)));
  const address = [customer.street, customer.city, [customer.state, customer.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return buildSnowCustomerSheet(detail, address, settings.guideTolerancePct);
}
