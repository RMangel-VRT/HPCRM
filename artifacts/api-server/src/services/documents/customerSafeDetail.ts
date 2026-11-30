/** Shared by the estimate and invoice documents and the QuickBooks invoice body. */
/** Material snapshots own a known "category · SKU" detail format. Remove that
 * SKU segment, not product names in the name field. Other line types only lose
 * explicitly labeled SKU segments: ambiguous codes may be real model names/sizes.
 */
export function customerSafeDetail(detail: string | null, lineType?: string): string | null {
  if (!detail) return null;
  let parts = detail.split(/\s+·\s+/);
  if ((lineType === "hardscape" || lineType === "irrigation") && parts.length === 2) parts = parts.slice(0, 1);
  return parts.filter(part => !/^SKU\s*[:#]\s*\S+$/i.test(part)).join(" · ").trim() || null;
}
