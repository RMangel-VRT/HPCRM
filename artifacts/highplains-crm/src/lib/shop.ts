import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/hooks/use-auth";
import { apiRequest } from "@/lib/queryClient";
import { companyHeaders, invalidateEquipmentProjections } from "@/lib/snow";
import { localDateString } from "@/shared/scheduleBy";
import { accessRole } from "../../../../lib/db/src/accessRole";
import type {
  JobItemKind, JobItemResult, JobKind, JobStatus, JobSystem, MeterEstimate, MeterType, NextService, PartState,
} from "../../../../lib/db/src/equipmentService";

// ── Paths and rail ──────────────────────────────────────────────────────────
const BASE = "/dashboard/equipment";
export const SHOP_PATHS = {
  list: BASE,
  overview: `${BASE}/overview`,
  renewals: `${BASE}/renewals`,
  accounts: `${BASE}/accounts`,
  replacement: `${BASE}/replacement`,
  costs: `${BASE}/costs`,
  shop: `${BASE}/shop`,
  meter: `${BASE}/meter-check`,
  parts: `${BASE}/parts`,
  schedule: `${BASE}/schedule`,
  history: `${BASE}/history`,
  plans: `${BASE}/service-plans`,
  job: (id: string) => `${BASE}/jobs/${id}`,
  unit: (id: string) => `${BASE}/${id}`,
};
export type EquipmentRailKey = "shop" | "meter" | "parts" | "schedule" | "history" | "list" | "plans"
  | "overview" | "renewals" | "accounts" | "replacement" | "costs";

/** The rail item for a path, or null when the path is outside the Equipment section. */
export function equipmentRailKey(path: string): EquipmentRailKey | null {
  const match = path.split(/[?#]/)[0].match(/^\/dashboard\/equipment(?:\/([^/]+))?(?=\/|$)/);
  if (!match) return null;
  const fixed: Record<string, EquipmentRailKey> = {
    shop: "shop", jobs: "shop", "meter-check": "meter", parts: "parts", schedule: "schedule",
    history: "history", "service-plans": "plans", overview: "overview", renewals: "renewals", accounts: "accounts",
    replacement: "replacement", costs: "costs",
  };
  return fixed[match[1] ?? ""] ?? "list";
}

/** The shop (admin or shop manager) works jobs; office reads and adds the outside bill. */
export const worksShop = (role: string | null | undefined) =>
  ["admin", "shop_manager"].includes(accessRole(role ?? ""));

// ── API shapes ──────────────────────────────────────────────────────────────
export interface ShopUnit {
  id: string; name: string; equipmentType: string; meterType: MeterType | null; status: string;
  snowRole: string | null; year: number | null; make: string | null; model: string | null;
  licensePlate: string | null; description: string;
}
export interface ShopJob {
  id: string; jobNumber: number; equipmentId: string; kind: JobKind; status: JobStatus; title: string;
  note: string | null; system: JobSystem | null; reportedByName: string | null; hours: number | null;
  vendorName: string | null; vendorCostCents: number | null; openedOn: string; startedOn: string | null; finishedOn: string | null;
  unit: ShopUnit; totalCents: number; daysDown: number | null; partCount: number; partsHere: boolean;
}
export interface ShopPart { id: string; name: string; quantity: number; unitCostCents: number | null; state: PartState }
export interface ShopItem { id: string; kind: JobItemKind; label: string; result: JobItemResult | null }
export interface ShopFile {
  id: string; fileName: string; fileType: string; storagePath: string; documentKind: string | null;
}
export interface ShopJobDetail extends ShopJob { items: ShopItem[]; parts: ShopPart[]; files: ShopFile[] }
export interface DueUnit extends Omit<ShopUnit, "meterType"> { meterType: MeterType; nextService: NextService }
export interface ShopBoard {
  due: DueUnit[]; next: ShopJob[]; inShop: ShopJob[]; waitingParts: ShopJob[]; finished: ShopJob[];
}
export interface ScheduleUnit extends Omit<ShopUnit, "meterType" | "description"> {
  meterType: MeterType; estimate: MeterEstimate | null; nextService: NextService | null;
  needsStart: { taskId: string; name: string }[];
}
export interface ShopCounts {
  jobs: number; partsNotHere: number; meterCheckDue: boolean; meterUnits: number;
  /** Sent to the office only. */
  renewalsDue?: number;
  /** Units suggested Replace with no decision. */
  replacementsDue?: number;
}
export interface OpenPart extends ShopPart {
  jobId: string; jobNumber: number; jobTitle: string; jobStatus: JobStatus; equipmentId: string; unitName: string;
}
export interface MeterCheckUnit extends Omit<ScheduleUnit, "nextService" | "needsStart"> {
  lastReading: { value: number; readOn: string } | null;
}
export interface MeterCheck {
  lastCheck: { doneOn: string } | null; nextDueOn: string; units: MeterCheckUnit[]; stored: MeterCheckUnit[];
}
export interface ServiceTask {
  id: string; equipmentType: string; name: string; everyMeter: number | null; everyMonths: number | null;
  position: number;
}

// ── Requests ────────────────────────────────────────────────────────────────
/** Every request names the company it was started for, so a company switch is refused. */
export async function shopRequest<T>(companyId: string | null | undefined, method: string, path: string, body?: unknown) {
  const res = await apiRequest(method, `/api/shop${path}`, body, companyHeaders(companyId));
  return (res.status === 204 ? null : await res.json()) as T;
}

export function useShopQuery<T>(path: string, enabled = true) {
  const { user } = useAuth();
  const companyId = user?.activeCompanyId;
  return useQuery<T>({
    queryKey: ["/api/shop", companyId ?? null, path],
    queryFn: () => shopRequest<T>(companyId, "GET", path),
    // Other people work the same board, so reopening a page reads it again.
    staleTime: 0,
    enabled,
  });
}

/** After any change to a job, part, reading, plan or a unit's status. */
export function useRefreshShop() {
  const qc = useQueryClient();
  return useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["/api/shop"] });
    invalidateEquipmentProjections(qc);
  }, [qc]);
}

export interface ShopFailure { status: number; message: string; code?: string; equipmentId?: string; jobId?: string }
export function shopFailure(error: unknown): ShopFailure {
  const text = error instanceof Error ? error.message : String(error);
  const match = text.match(/^(\d{3}): ([\s\S]*)$/);
  if (!match) return { status: 0, message: text };
  try {
    const body = JSON.parse(match[2]) as Partial<ShopFailure>;
    return { ...body, status: Number(match[1]), message: body.message ?? match[2] };
  } catch { return { status: Number(match[1]), message: match[2] }; }
}

// ── Display ─────────────────────────────────────────────────────────────────
export const today = () => localDateString(new Date());
export const daysUntil = (date: string, from = today()) =>
  Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** Typed text to a number; null when blank, NaN when it is not a number. */
export function parseNumber(value: string): number | null {
  const text = value.replace(/[$,\s]/g, "");
  return text === "" ? null : Number(text);
}
export const parseCents = (value: string) => {
  const amount = parseNumber(value);
  return amount === null ? null : Math.round(amount * 100);
};

/**
 * The server stores shop wording in English. Known names are shown in the
 * viewer's language; anything a person typed is shown as typed.
 */
const STORED_NAMES: Record<string, string> = {
  "Oil and filter": "oil", "Tire rotation": "rotate", "Brake service": "brake", "Transmission service": "trans",
  "Repack wheel bearings": "bearings", "Lights, brakes and coupler": "trailerLights", "Sharpen or swap blades": "blades",
  "Belts and spindles": "beltsSpindles", "Hydraulic filter": "hydraulicFilter", "Full grease": "grease",
  "Snow prep: plow, battery, belts": "snowPrepAtv", "Snow prep: hydraulics, edge, wiring": "snowPrepPlow",
  "Tires": "tires", "Brakes": "brakes", "Lights and signals": "lightsSignals", "Fluid leaks": "leaks",
  "Belts and hoses": "beltsHoses", "Hitch": "hitch", "Coupler and chains": "coupler", "Deck and ramps": "deckRamps",
  "Deck and spindles": "deckSpindles", "Belts": "belts", "Safety switches": "switches",
  "Hydraulic hoses": "hoses", "Lights": "lights", "Seat bar and belt": "seat", "Plow mount": "plowMount",
  "Cutting edge": "edge", "Wiring and lights": "wiring", "Mounts": "mounts",
};

export function useShopText() {
  const { t, i18n } = useTranslation();
  const locale = i18n?.language?.startsWith("es") ? "es-US" : "en-US";
  const name = (stored: string) => (STORED_NAMES[stored] ? t(`shop.names.${STORED_NAMES[stored]}`) : stored);
  const day = (date: string) => new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${date}T00:00:00Z`));
  return {
    t,
    name,
    day,
    num: (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 1 }),
    money: (cents: number) => new Intl.NumberFormat(locale, { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol" })
      .format(cents / 100),
    unit: (meterType: MeterType) => (meterType === "none" ? "" : t(`shop.unit.${meterType}`)),
    jobTitle: (title: string) => {
      if (title.startsWith("Service: ")) {
        // A task name may itself hold a comma, so replace whole known names.
        const work = Object.keys(STORED_NAMES).sort((a, b) => b.length - a.length)
          .reduce((text, stored) => text.replace(stored, () => name(stored)), title.slice(9));
        return `${t("shop.serviceTitle")}: ${work}`;
      }
      const item = title.match(/^(.+) needs work$/)?.[1];
      return item && STORED_NAMES[item] ? `${name(item)}: ${t("shop.needsWorkTitle")}` : title;
    },
    note: (note: string) => {
      const found = note.match(/^Found during job (\d+)\.$/)?.[1];
      return found ? `${t("shop.foundDuring")} ${found}.` : note;
    },
  };
}
