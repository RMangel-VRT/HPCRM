import { dateOnly } from "@/components/contracts/contractFormat";

export { equipmentDescription } from "../../../../lib/db/src/equipmentService";

/** These timestamp columns carry calendar dates, not Denver-projected instants. */
export function equipmentDateInput(value: string | Date | null | undefined): string {
  if (!value) return "";
  const text = value instanceof Date ? value.toISOString() : value;
  return /^\d{4}-\d{2}-\d{2}/.exec(text)?.[0] ?? "";
}

export function equipmentDateLabel(value: string | Date | null | undefined): string {
  return value ? dateOnly(equipmentDateInput(value)) : "-";
}
