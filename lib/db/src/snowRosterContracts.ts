import { z } from "zod/v4";
import { isCalendarDate } from "./schema/calendarDate";

export const SNOW_PERSON_ROLES = ["shoveler", "truck_driver", "skid_driver", "atv_driver"] as const;
export const SNOW_METHODS = ["hand", "snowblower", "atv", "plow", "skid", "ice_melt"] as const;
const optionalText = z.string().trim().max(10000).transform(v => v || null).nullable().optional();
const optionalId = z.preprocess(v => v === "" ? null : v, z.string().min(1).max(200).nullable().optional());
export const snowDate = z.preprocess(v => v === "" ? null : v,
  z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDate).nullable().optional());
export const subcontractorFields = z.object({
  name: z.string().trim().min(1).max(200), contactName: optionalText, phone: optionalText,
  email: z.preprocess(v => v === "" ? null : v, z.string().trim().email().nullable().optional()),
  handles: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
  hasAppLogin: z.boolean().optional(), userId: optionalId,
  coiExpiresOn: snowDate, isActive: z.boolean().optional(), notes: optionalText,
}).strict();
export const snowPersonFields = z.object({
  name: z.string().trim().min(1).max(200), phone: optionalText,
  roles: z.array(z.enum(SNOW_PERSON_ROLES)).max(4).optional(),
  userId: optionalId, isActive: z.boolean().optional(),
}).strict();
export const snowTeamFields = z.object({
  name: z.string().trim().min(1).max(200),
  color: z.preprocess(v => v === "" ? null : v, z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional()),
  kind: z.enum(["crew", "subcontractor"]),
  leaderPersonId: optionalId, subcontractorId: optionalId,
  methods: z.array(z.enum(SNOW_METHODS)).max(6).optional(),
  sortOrder: z.number().int().min(0).max(2147483647).optional(),
  personIds: z.array(z.string().min(1)).max(500).optional(),
  equipmentIds: z.array(z.string().min(1)).max(500).optional(),
  seasonEquipmentIds: z.array(z.string().min(1)).max(500).optional(),
  leaderReplacements: z.array(z.object({
    teamId: z.string().min(1).max(200), personId: z.string().min(1).max(200),
  }).strict()).max(500).optional(),
}).strict();
export type SnowTeamInput = z.infer<typeof snowTeamFields>;
export function validSnowTeamKind(team: { kind: string; leaderPersonId?: string | null; subcontractorId?: string | null }) {
  return team.kind === "crew" ? !!team.leaderPersonId && !team.subcontractorId
    : team.kind === "subcontractor" && !!team.subcontractorId && !team.leaderPersonId;
}
export type InsuranceStatus = "missing" | "expired" | "expiring" | "valid";
export function insuranceStatus(sub: { coiFilePath?: string | null; coiExpiresOn?: string | null }, today: string): InsuranceStatus {
  if (!sub.coiFilePath || !sub.coiExpiresOn) return "missing";
  if (sub.coiExpiresOn < today) return "expired";
  const horizon = new Date(`${today}T12:00:00Z`);
  horizon.setUTCDate(horizon.getUTCDate() + 30);
  return sub.coiExpiresOn <= horizon.toISOString().slice(0, 10) ? "expiring" : "valid";
}
export type SnowWarning = { code: string; name?: string };
export function snowTeamWarnings(team: { methods: string[] }, items: {
  name: string; snowRole: string | null; status: string; ownership: string; rentalTo?: string | null;
}[], seasonEnd: string, sub: { coiFilePath?: string | null; coiExpiresOn?: string | null } | null, today: string): SnowWarning[] {
  const warnings: SnowWarning[] = [];
  for (const [method, role] of [["plow", "plow_truck"], ["skid", "skid_loader"], ["atv", "atv"]]) {
    if (team.methods.includes(method) && !items.some(item => item.snowRole === role)) warnings.push({ code: `missing_${role}` });
  }
  for (const item of items) {
    if (["in_repair", "out_of_service"].includes(item.status)) warnings.push({ code: `equipment_${item.status}`, name: item.name });
    if (item.ownership === "rental" && item.rentalTo && item.rentalTo < seasonEnd) warnings.push({ code: "rental_ends_early", name: item.name });
  }
  if (sub) {
    const status = insuranceStatus(sub, today);
    if (status !== "valid") warnings.push({ code: `insurance_${status}` });
  }
  return warnings;
}
