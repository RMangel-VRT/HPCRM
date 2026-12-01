import { dateOnly } from "@/components/contracts/contractFormat";

export interface EquipmentDetails {
  year?: number | null;
  make?: string | null;
  model?: string | null;
  licensePlate?: string | null;
}

/** Vehicle facts are secondary to the crew's own name for the unit. */
export function equipmentDescription(unit: EquipmentDetails): string {
  const vehicle = [unit.year, unit.make?.trim(), unit.model?.trim()].filter(v => v != null && v !== "").join(" ");
  return [vehicle, unit.licensePlate?.trim()].filter(Boolean).join(" · ");
}

/** These timestamp columns carry calendar dates, not Denver-projected instants. */
export function equipmentDateInput(value: string | Date | null | undefined): string {
  if (!value) return "";
  const text = value instanceof Date ? value.toISOString() : value;
  return /^\d{4}-\d{2}-\d{2}/.exec(text)?.[0] ?? "";
}

export function equipmentDateLabel(value: string | Date | null | undefined): string {
  return value ? dateOnly(equipmentDateInput(value)) : "-";
}
