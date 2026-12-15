import { z } from "zod/v4";
import { ACCUMULATION_CHECK_SCOPES } from "./snowBillingPricing";

const quantityString = z.union([
  z.string().trim().regex(/^\d+(\.\d{1,2})?$/, "Quantity must be a non-negative number with up to 2 decimal places"),
  z.number().finite().min(0).max(999999999).transform(n => n.toFixed(2)),
]);

export const accumulationCheckScope = z.preprocess(
  v => v === "" || v === null ? undefined : v,
  z.enum(ACCUMULATION_CHECK_SCOPES).optional(),
);

export const accumulationCheckCents = z.number().int().min(0).max(2147483647).nullable().optional();

export const snowBillingLinePatchInput = z.object({
  quantity: quantityString.optional(),
  rateCents: z.number().int().min(0).max(2147483647).nullable().optional(),
  description: z.string().trim().min(1).max(500).optional(),
  included: z.boolean().optional(),
}).strict();

export const snowBillingLineCreateInput = z.object({
  customerId: z.string().min(1),
  description: z.string().trim().min(1).max(500),
  detail: z.string().trim().max(1000).nullable().optional(),
  quantity: quantityString,
  unit: z.string().trim().min(1).max(20).default("HR"),
  rateCents: z.number().int().min(0).max(2147483647),
}).strict();

export const snowBillingSettingsPatchInput = z.object({
  accumulationCheckCents: z.number().int().min(0).max(2147483647).optional(),
  accumulationCheckDetail: z.string().trim().min(1).max(1000).optional(),
  accumulationCheckMemo: z.string().trim().min(1).max(2000).optional(),
  snowEventId: z.string().trim().min(1).optional(),
}).strict().refine(
  v =>
    v.accumulationCheckCents !== undefined ||
    v.accumulationCheckDetail !== undefined ||
    v.accumulationCheckMemo !== undefined,
  "At least one setting field is required",
);

export const snowStormWeatherPatchInput = z.object({
  summaryText: z.string().trim().max(2000).optional(),
  resetToGenerated: z.boolean().optional(),
}).strict().refine(
  v => v.summaryText !== undefined || v.resetToGenerated === true,
  "Either summaryText or resetToGenerated is required",
);

const isoDateTime = z.string().trim().min(1).refine(v => !Number.isNaN(Date.parse(v)), "Invalid date/time");

export const snowEventDatesPatchInput = z.object({
  eventStartDateTime: isoDateTime,
  eventEndDateTime: isoDateTime,
  reason: z.string().trim().min(1, "Reason is required").max(500),
}).strict().refine(
  v => Date.parse(v.eventEndDateTime) > Date.parse(v.eventStartDateTime),
  { message: "End time must be after start time", path: ["eventEndDateTime"] },
);

export const SNOW_PHOTO_MAX_BYTES = 25 * 1024 * 1024;
export const SNOW_PHOTO_CAPTION_MAX = 240;

export const snowPhotoUploadUrlInput = z.object({
  customerId: z.string().trim().min(1),
  contentType: z.string().trim().min(1).max(200).default("application/octet-stream"),
  size: z.number().int().min(1).max(SNOW_PHOTO_MAX_BYTES),
  originalFileName: z.string().trim().min(1).max(300).optional(),
}).strict();

export const snowPhotoRegisterInput = z.object({
  uploadToken: z.string().trim().min(1).max(4096),
  originalFileName: z.string().trim().min(1).max(300).optional(),
  caption: z.string().trim().max(SNOW_PHOTO_CAPTION_MAX).nullable().optional(),
}).strict();

export const snowPhotoPatchInput = z.object({
  caption: z.string().trim().max(SNOW_PHOTO_CAPTION_MAX).nullable(),
}).strict();
