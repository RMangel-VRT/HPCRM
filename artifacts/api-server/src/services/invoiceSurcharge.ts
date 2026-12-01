import type { InvoiceDto } from "@workspace/db/invoice-contracts";
import { basisPointsToPercentString } from "@workspace/db/estimate-math";

type Settings = Pick<InvoiceDto, "fuelSurchargeKind" | "fuelSurchargeValue" | "fuelSurchargeLabel">;
export function invoiceSurchargeSetting(invoice: Settings) {
  return invoice.fuelSurchargeKind && invoice.fuelSurchargeValue != null
    ? { kind: invoice.fuelSurchargeKind, value: invoice.fuelSurchargeValue } : null;
}
export function invoiceSurchargeLabel(invoice: Settings): string {
  const name = invoice.fuelSurchargeLabel || "Fuel surcharge";
  return invoice.fuelSurchargeKind === "percent" && invoice.fuelSurchargeValue != null
    ? `${name} (${basisPointsToPercentString(invoice.fuelSurchargeValue)}%)` : name;
}
