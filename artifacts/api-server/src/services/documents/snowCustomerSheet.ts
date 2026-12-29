import { documentHtml, firstHeader, escapeHtml as e, MOUNTAIN_RESERVE } from "./layout";
import { SNOWFALL_BANDS, type SnowfallBand } from "../../../../../lib/db/src/snowGuideContracts";

export interface SnowSheetRange { lowCents: number; highCents: number }
export interface SnowCustomerSheetModel {
  season: string; customerName: string; address: string;
  /** Null when any standard was entered by hand, so no storm count is claimed. */
  storms: number | null;
  /** Null when no light cell has a price; the column is then left out. */
  light: Record<SnowfallBand, SnowSheetRange | null> | null;
  full: Record<SnowfallBand, SnowSheetRange | null>;
}

const BAND_LABELS: Record<SnowfallBand, string> = { under_2: 'Under 2"', "2_4": '2 to 4"', "4_6": '4 to 6"', "6_plus": '6" and up' };
const dollars = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
const cell = (range: SnowSheetRange | null) => range ? `${dollars(range.lowCents)} – ${dollars(range.highCents)}` : "Varies";

export function snowCustomerSheetHtml(model: SnowCustomerSheetModel): string {
  const intro = model.storms == null ? "These are typical costs for one storm at your property."
    : `These are typical costs for one storm at your property, based on ${model.storms} past ${model.storms === 1 ? "storm" : "storms"} we serviced there.`;
  const columns = [...(model.light ? [["Light visit", model.light] as const] : []), ["Full service", model.full] as const];
  return documentHtml(`<style>
  .band{padding:20px 56px 18px}.band img{height:56px}.band h1{font-size:21pt}
  .content{padding:24px 56px 0;overflow-wrap:anywhere}.label{font-size:7pt;margin:0 0 3px}
  .prepared{font-size:10pt;margin-bottom:18px}.intro{margin:0 0 16px}
  .sheet th{font-size:8.5pt;padding:9px 8px}.sheet td{padding:11px 8px;font-size:12pt}.sheet td:first-child{font-weight:600}
  h2{margin:24px 0 7px}ul{margin:0;padding-left:18px}li{margin:2px 0}
  .invoice-note{margin:0}.footnote{font-size:8.5pt;color:#4f5a53;background:#eef6e3;border:1px solid #8cc640;padding:10px;margin-top:24px}
  .mountain-space{height:${MOUNTAIN_RESERVE}px}
  </style>${firstHeader({ title: "What to expect this winter", number: "", dateLine: model.season })}
  <main class="content"><div class="prepared"><div class="label">Prepared for</div><strong>${e(model.customerName)}</strong><br>${e(model.address)}</div>
  <p class="intro">${e(intro)}</p>
  <table class="sheet"><thead><tr><th>Snowfall</th>${columns.map(([label]) => `<th>${label}</th>`).join("")}</tr></thead><tbody>
  ${SNOWFALL_BANDS.map(band => `<tr><td>${e(BAND_LABELS[band])}</td>${columns.map(([, ranges]) => `<td>${e(cell(ranges[band]))}</td>`).join("")}</tr>`).join("")}
  </tbody></table>
  <h2>What can raise the cost</h2>
  <ul><li>Drifting</li><li>Ice or refreezing</li><li>A second round of snow</li><li>Holidays</li><li>Parked cars that block plowing</li></ul>
  <h2>What you will see on the invoice</h2>
  <p class="invoice-note">Snowfall in your area, the work done, and the hours and materials used.</p>
  <p class="footnote">These are estimates for budgeting, not fixed prices or a limit on charges. Your contract's rates and terms apply, and you are billed for the work performed. A storm can cost more or less than shown.</p>
  <div class="mountain-space"></div></main>`);
}
