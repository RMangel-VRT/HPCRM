import { z } from "zod/v4";
import { SNOW_ROLES, snowRoleSchema } from "@workspace/db";
import type { RequestHandler } from "express";
import type { UserWithContext } from "../auth";
import { isCalendarDate } from "../../../../lib/db/src/schema/calendarDate";

/** Only the new field is normalized; legacy equipment payload behavior is unchanged. */
export const validateEquipmentSnowRole: RequestHandler = (req, res, next) => {
  if (!Object.prototype.hasOwnProperty.call(req.body ?? {}, "snowRole")) { next(); return; }
  // Existing equipment routes still enforce their own authentication and roles.
  if (!req.isAuthenticated?.()) { res.status(401).send("Not authenticated"); return; }
  const user = req.user as UserWithContext;
  const expected = req.get("X-Company-Id");
  if (expected && expected !== user.activeCompanyId) {
    res.status(409).json({ message: "Active company changed. Reload and try again." }); return;
  }
  const parsed = snowRoleSchema.safeParse(req.body.snowRole);
  if (!parsed.success) { res.status(400).json({ message: "Invalid snow role", errors: parsed.error.issues }); return; }
  req.body.snowRole = parsed.data;
  next();
};

const optionalText = z.string().trim().transform(value => value || null).nullable().optional();
const optionalDate = z.preprocess(value => value === "" ? null : value,
  z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDate, "Invalid calendar date").nullable().optional());
export const seasonEquipmentFields = z.object({
  name: z.string().trim().min(1).max(200),
  makeModel: optionalText,
  snowRole: z.enum(SNOW_ROLES),
  ownership: z.enum(["rental", "subcontractor"]),
  rentalVendor: optionalText,
  rentalRate: optionalText,
  rentalFrom: optionalDate,
  rentalTo: optionalDate,
  // There is no subcontractor directory in SN1. Never accept unvalidated IDs.
  subcontractorId: z.preprocess(value => value === "" ? null : value, z.null().optional()),
  notes: optionalText,
}).strict();
export const seasonEquipmentPatch = seasonEquipmentFields.partial();
export function rentalDatesValid(value: { rentalFrom?: string | null; rentalTo?: string | null }): boolean {
  return !value.rentalFrom || !value.rentalTo || value.rentalFrom <= value.rentalTo;
}
