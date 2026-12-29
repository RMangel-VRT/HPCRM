import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  customers,
  invoices,
  invoiceEvents,
  invoiceLines,
  invoiceNumberSequences,
  invoicePhotos,
  invoiceQboPushes,
  invoiceSends,
  snowBillingLines,
  snowBillingSettings,
  snowEventLog,
  snowEvents,
  snowGuideChecks,
  snowRunStops,
  snowStopWork,
  snowTeams,
  snowStormPhotos,
  snowStormWeather,
  users,
  buildAccumulationCheckLineSpec,
  computeLineAmountCents,
  DEFAULT_ACCUMULATION_CHECK_CENTS,
  DEFAULT_ACCUMULATION_CHECK_DETAIL,
  DEFAULT_ACCUMULATION_CHECK_MEMO,
  formatHundredthsDb,
  formatQuantityDisplay,
  formatStormDateLabel,
  parseDecimalToHundredths,
  priceIceMeltLine,
  priceServiceWorkLine,
  snowHolidayName,
  type SnowBillingLine,
  type SnowEvent,
} from "@workspace/db";
import { formatInvoiceNumber, type InvoiceCategory, type StormSendListRow } from "@workspace/db/invoice-contracts";
import type { z } from "zod/v4";
import type {
  snowBillingLineCreateInput,
  snowBillingLinePatchInput,
  snowBillingSettingsPatchInput,
  snowEventDatesPatchInput,
  snowReviewIcePatchInput,
  snowReviewWorkCreateInput,
  snowReviewWorkPatchInput,
} from "@workspace/db";
import { db, type AppTransaction } from "../db";
import { companyToday } from "../lib/companyDay";
import { customerContractProjector, findGoverningSnowTerm, loadCustomerContractInputs } from "../lib/customerContractSummary";
import { invoiceLineAmount } from "./invoiceMath";
import { loadInvoiceRecipients } from "./invoiceRecipients";
import { mutateDraft } from "./invoices";
import { activePostingKeySet } from "./qboItems";
import { appendStormLog, eventScope, requireStorm, stormSeason, syncImpactsFromRunSheet } from "./snowRuns";
import { computeSuggestedHours, isServiceRecorded, unrecordedServices } from "../../../../lib/db/src/snowRunContracts";
import {
  SNOW_GUIDE_REASONS, SNOW_GUIDE_TOLERANCE, type SnowBillingGuideDto, type SnowGuideCheckInput,
} from "../../../../lib/db/src/snowGuideContracts";
import { readStormGuideChecks } from "./snowGuideCheck";
import { regenerateCustomerStormSummaryTx } from "./snowStormWeather";
import { lockSnowCompany, SnowError } from "./snowTeams";

/** RC4: invoice report category by billing line kind. */
const SNOW_REPORT_CATEGORIES = { service: "Snow service", ice_melt: "Ice melt", check: "Check", added: "Added" } as const;

type Connection = typeof db | AppTransaction;

export interface SnowBillingSettingsDto {
  companyId: string;
  accumulationCheckCents: number;
  accumulationCheckDetail: string;
  accumulationCheckMemo: string;
  guideTolerancePct: number;
  updatedById: string | null;
  updatedAt: string | null;
}

export interface SnowBillingLineDto extends SnowBillingLine {
  amountCents: number | null;
  invoiced: boolean;
  invoiceId: string | null;
  invoiceNumber: string | null;
  workPeople?: number | null;
  workHours?: number | null;
  workCorrectedFrom?: string | null;
}

export interface SnowBillingCustomerGroup {
  customerId: string;
  customerName: string;
  termId: string | null;
  seasonLabel: string | null;
  termStatus: string | null;
  billingBasis: "time_and_materials" | "flat_rate" | "no_contract";
  serviced: boolean;
  teamSummary: string | null;
  primaryStopId: string | null;
  lines: SnowBillingLineDto[];
  subtotalCents: number;
  missingServices: SnowMissingService[];
  guide: SnowBillingGuideDto | null;
}

export interface SnowMissingService {
  stopId: string;
  method: typeof snowStopWork.$inferSelect["method"];
  stopWorkId: string | null;
  suggestedHours: number | null;
  /** The stop's last service cannot be dropped: a stop must keep at least one. */
  onlyService: boolean;
}

export interface SnowBillingReviewPayload {
  eventId: string;
  stormDate: string;
  eventStartDateTime: string;
  eventEndDateTime: string | null;
  weatherStatus: "idle" | "running" | "done" | "failed";
  weatherStatusAt: string | null;
  holiday: { isHoliday: boolean; name: string | null };
  accumulationCheck: {
    enabled: boolean;
    cents: number;
    scope: "unserviced" | "all";
    defaultCents: number;
    defaultDetail: string;
    memo: string;
  };
  customers: SnowBillingCustomerGroup[];
  checks: Array<SnowBillingLineDto & { customerName: string }>;
  summary: {
    includedTotalCents: number;
    servicedTotalCents: number;
    checksTotalCents: number;
    includedChecksCount: number;
    totalChecksCount: number;
    invoiceableCustomerCount: number;
    uninvoicedCustomerCount: number;
    liveInvoiceCount: number;
    billed: boolean;
    missingRateCount: number;
    unparsedMinimumCount: number;
    holidayApplied: boolean;
    missingServiceCount: number;
    guideReasonNeededCount: number;
    guideTotalCents: number;
  };
}

export interface CreateStormInvoicesResult {
  created: number;
  appended: number;
  invoiceIds: string[];
}

export async function readSnowBillingSettings(
  companyId: string,
  connection: Connection = db,
): Promise<SnowBillingSettingsDto> {
  const [row] = await connection
    .select()
    .from(snowBillingSettings)
    .where(eq(snowBillingSettings.companyId, companyId));
  if (!row) {
    return {
      companyId,
      accumulationCheckCents: DEFAULT_ACCUMULATION_CHECK_CENTS,
      accumulationCheckDetail: DEFAULT_ACCUMULATION_CHECK_DETAIL,
      accumulationCheckMemo: DEFAULT_ACCUMULATION_CHECK_MEMO,
      guideTolerancePct: SNOW_GUIDE_TOLERANCE.default,
      updatedById: null,
      updatedAt: null,
    };
  }
  return {
    companyId: row.companyId,
    accumulationCheckCents: row.accumulationCheckCents,
    accumulationCheckDetail: row.accumulationCheckDetail,
    accumulationCheckMemo: row.accumulationCheckMemo,
    guideTolerancePct: row.guideTolerancePct,
    updatedById: row.updatedById,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function updateSnowBillingSettings(
  companyId: string,
  userId: string,
  input: z.infer<typeof snowBillingSettingsPatchInput>,
): Promise<SnowBillingSettingsDto> {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const current = await readSnowBillingSettings(companyId, tx);
    const nextCents = input.accumulationCheckCents ?? current.accumulationCheckCents;
    const nextDetail = input.accumulationCheckDetail ?? current.accumulationCheckDetail;
    const nextMemo = input.accumulationCheckMemo ?? current.accumulationCheckMemo;
    const nextTolerance = input.guideTolerancePct ?? current.guideTolerancePct;
    const now = new Date();
    const [saved] = await tx
      .insert(snowBillingSettings)
      .values({
        companyId,
        accumulationCheckCents: nextCents,
        accumulationCheckDetail: nextDetail,
        accumulationCheckMemo: nextMemo,
        guideTolerancePct: nextTolerance,
        updatedById: userId,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: snowBillingSettings.companyId,
        set: {
          accumulationCheckCents: nextCents,
          accumulationCheckDetail: nextDetail,
          accumulationCheckMemo: nextMemo,
          guideTolerancePct: nextTolerance,
          updatedById: userId,
          updatedAt: now,
        },
      })
      .returning();

    if (input.accumulationCheckMemo !== undefined) {
      if (input.snowEventId) {
        const event = await requireStorm(tx, companyId, input.snowEventId, false);
        await appendStormLog(tx, companyId, event.id, userId, "Updated accumulation check invoice wording");
      }

      // Sync memo on check-only draft invoices (scoped to snowEventId if provided); issued invoices never change.
      const stormLines = await tx
        .select({
          id: snowBillingLines.id,
          snowEventId: snowBillingLines.snowEventId,
          customerId: snowBillingLines.customerId,
          kind: snowBillingLines.kind,
        })
        .from(snowBillingLines)
        .where(input.snowEventId
          ? and(eq(snowBillingLines.companyId, companyId), eq(snowBillingLines.snowEventId, input.snowEventId))
          : eq(snowBillingLines.companyId, companyId));

      if (stormLines.length > 0) {
        const eventIds = [...new Set(stormLines.map(l => l.snowEventId))];
        const doneStops = await tx
          .select({ snowEventId: snowRunStops.snowEventId, customerId: snowRunStops.customerId })
          .from(snowRunStops)
          .where(and(
            eq(snowRunStops.companyId, companyId),
            inArray(snowRunStops.snowEventId, eventIds),
            eq(snowRunStops.status, "done"),
          ));

        const servicedKeys = new Set<string>();
        for (const s of doneStops) servicedKeys.add(`${s.snowEventId}:${s.customerId}`);
        for (const l of stormLines) {
          if (l.kind === "service" || l.kind === "ice_melt") {
            servicedKeys.add(`${l.snowEventId}:${l.customerId}`);
          }
        }

        const checkOnlyLineIds = stormLines
          .filter(l => !servicedKeys.has(`${l.snowEventId}:${l.customerId}`))
          .map(l => l.id);

        if (checkOnlyLineIds.length > 0) {
          const draftLinks = await tx
            .select({ invoiceId: invoices.id })
            .from(invoiceLines)
            .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
            .where(and(
              eq(invoiceLines.companyId, companyId),
              eq(invoiceLines.sourceType, "snow_billing_line"),
              eq(invoiceLines.live, true),
              inArray(invoiceLines.sourceId, checkOnlyLineIds),
              eq(invoices.companyId, companyId),
              eq(invoices.status, "draft"),
            ));
          const draftInvoiceIds = [...new Set(draftLinks.map(r => r.invoiceId))];
          if (draftInvoiceIds.length > 0) {
            await tx
              .update(invoices)
              .set({ memo: nextMemo, updatedAt: now })
              .where(and(
                eq(invoices.companyId, companyId),
                inArray(invoices.id, draftInvoiceIds),
                eq(invoices.status, "draft"),
              ));
          }
        }
      }
    }

    return {
      companyId: saved.companyId,
      accumulationCheckCents: saved.accumulationCheckCents,
      accumulationCheckDetail: saved.accumulationCheckDetail,
      accumulationCheckMemo: saved.accumulationCheckMemo,
      guideTolerancePct: saved.guideTolerancePct,
      updatedById: saved.updatedById,
      updatedAt: saved.updatedAt.toISOString(),
    };
  });
}

type LiveSnowInvoiceRef = {
  invoiceId: string;
  invoiceNumber: string;
  status: string;
  deliveryState: string;
  customerId: string;
};

async function loadLiveSnowInvoiceMap(
  connection: Connection,
  companyId: string,
  billingLineIds: string[],
): Promise<Map<string, LiveSnowInvoiceRef>> {
  const map = new Map<string, LiveSnowInvoiceRef>();
  if (!billingLineIds.length) return map;
  const rows = await connection
    .select({
      sourceId: invoiceLines.sourceId,
      invoiceId: invoices.id,
      invoicePrefix: invoices.invoicePrefix,
      invoiceSeq: invoices.invoiceSeq,
      status: invoices.status,
      deliveryState: invoices.deliveryState,
      customerId: invoices.customerId,
    })
    .from(invoiceLines)
    .innerJoin(
      invoices,
      and(eq(invoices.id, invoiceLines.invoiceId), eq(invoices.companyId, companyId)),
    )
    .where(and(
      eq(invoiceLines.companyId, companyId),
      eq(invoiceLines.sourceType, "snow_billing_line"),
      eq(invoiceLines.live, true),
      inArray(invoiceLines.sourceId, billingLineIds),
    ));
  for (const r of rows) {
    if (!r.sourceId) continue;
    map.set(r.sourceId, {
      invoiceId: r.invoiceId,
      invoiceNumber: formatInvoiceNumber(r.invoicePrefix, r.invoiceSeq),
      status: r.status,
      deliveryState: r.deliveryState,
      customerId: r.customerId,
    });
  }
  return map;
}

/** Derive Billed status for one or more storm events: true iff the storm has at least one
 *  included billing line AND every included billing line is on a live issued + sent invoice. */
export async function computeStormBilledMap(
  connection: Connection,
  companyId: string,
  eventIds: string[],
): Promise<Map<string, boolean>> {
  const result = new Map<string, boolean>();
  for (const id of eventIds) result.set(id, false);
  if (!eventIds.length) return result;

  const included = await connection
    .select({ id: snowBillingLines.id, snowEventId: snowBillingLines.snowEventId })
    .from(snowBillingLines)
    .where(and(
      eq(snowBillingLines.companyId, companyId),
      inArray(snowBillingLines.snowEventId, eventIds),
      eq(snowBillingLines.included, true),
    ));
  if (!included.length) return result;

  const liveMap = await loadLiveSnowInvoiceMap(connection, companyId, included.map(r => r.id));
  const byEvent = new Map<string, string[]>();
  for (const row of included) {
    const list = byEvent.get(row.snowEventId) ?? [];
    list.push(row.id);
    byEvent.set(row.snowEventId, list);
  }
  for (const [eid, lineIds] of byEvent) {
    const allIssuedAndSent = lineIds.length > 0 && lineIds.every(lid => {
      const ref = liveMap.get(lid);
      return !!ref && ref.status === "issued" && ref.deliveryState === "sent";
    });
    result.set(eid, allIssuedAndSent);
  }
  return result;
}

function toLineDto(line: SnowBillingLine, liveRef?: LiveSnowInvoiceRef): SnowBillingLineDto {
  return {
    ...line,
    amountCents: computeLineAmountCents(line.quantity, line.rateCents),
    invoiced: !!liveRef,
    invoiceId: liveRef?.invoiceId ?? null,
    invoiceNumber: liveRef?.invoiceNumber ?? null,
  };
}

function formatTeamSummary(
  stops: Array<{ id: string; teamId: string | null }>,
  workByStop: Map<string, Array<{ people: number; method: string }>>,
  teamNames: Map<string, string>,
): string | null {
  if (!stops.length) return null;
  const names = [...new Set(stops.map(s => (s.teamId == null ? "Our crew" : (teamNames.get(s.teamId) ?? "Team"))))];
  const peopleCounts = stops.flatMap(s => (workByStop.get(s.id) ?? []).map(w => w.people));
  const maxPeople = peopleCounts.length ? Math.max(...peopleCounts) : null;
  const teamPart = names.join(" / ");
  if (maxPeople == null) return teamPart;
  return `${teamPart}, ${maxPeople} ${maxPeople === 1 ? "person" : "people"}`;
}

/** The one list behind both Review and the invoice block. Callers pass done stops only.
 *  Flat-rate and uncontracted customers bill no work; a live invoice settles a customer. */
function missingSnowServices(
  customerId: string,
  term: ReturnType<typeof findGoverningSnowTerm>,
  hasLiveInvoice: boolean,
  doneStops: Array<typeof snowRunStops.$inferSelect>,
  workRows: Array<typeof snowStopWork.$inferSelect>,
): SnowMissingService[] {
  if (!term || term.snowPricing === "flat_rate" || hasLiveInvoice) return [];
  return doneStops.filter(s => s.customerId === customerId).flatMap(stop => {
    const work = workRows.filter(w => w.stopId === stop.id);
    const methods = stop.methods as SnowMissingService["method"][];
    return unrecordedServices({ methods, work, iceMeltLbs: stop.iceMeltLbs }).map(method => ({
      stopId: stop.id,
      method,
      stopWorkId: work.find(w => w.method === method)?.id ?? null,
      suggestedHours: computeSuggestedHours(stop.arrivedAt, stop.leftAt, work.length),
      onlyService: methods.length === 1,
    }));
  });
}

/** Build or rebuild computed billing lines under caller-held company + event locks. */
export async function buildStormBillingLines(
  tx: AppTransaction,
  companyId: string,
  event: SnowEvent,
  options: { checksOnly?: boolean; dateChanged?: boolean } = {},
): Promise<void> {
  const stormDate = companyToday(event.eventStartDateTime);
  const doneStops = await tx.select().from(snowRunStops).where(and(
    eq(snowRunStops.companyId, companyId),
    eq(snowRunStops.snowEventId, event.id),
    eq(snowRunStops.status, "done"),
  )).orderBy(asc(snowRunStops.sortOrder), asc(snowRunStops.id));

  const workRows = doneStops.length
    ? await tx.select().from(snowStopWork).where(and(
      eq(snowStopWork.companyId, companyId),
      inArray(snowStopWork.stopId, doneStops.map(s => s.id)),
    )).orderBy(asc(snowStopWork.method), asc(snowStopWork.id))
    : [];

  const workByStop = new Map<string, typeof workRows>();
  for (const row of workRows) {
    const list = workByStop.get(row.stopId) ?? [];
    list.push(row);
    workByStop.set(row.stopId, list);
  }

  const [contractInputs, settings] = await Promise.all([
    loadCustomerContractInputs(tx, companyId, true),
    readSnowBillingSettings(companyId, tx),
  ]);
  const project = customerContractProjector(contractInputs, stormDate);

  const existing = await tx.select().from(snowBillingLines).where(and(
    eq(snowBillingLines.companyId, companyId),
    eq(snowBillingLines.snowEventId, event.id),
  )).for("update");

  const liveMap = await loadLiveSnowInvoiceMap(tx, companyId, existing.map(l => l.id));
  const isLineInvoiced = (line: SnowBillingLine) => liveMap.has(line.id);

  const now = new Date();
  const servicedCustomerIds = new Set(doneStops.map(s => s.customerId));

  if (!options.checksOnly) {
    type DesiredServiceLine = {
      key: string;
      customerId: string;
      termId: string | null;
      kind: "service" | "ice_melt";
      stopWorkId: string | null;
      stopId: string | null;
      method: "hand" | "snowblower" | "atv" | "plow" | "skid" | "ice_melt" | null;
      rateKey: string;
      description: string;
      detail: string;
      quantity: string;
      unit: string;
      rateCents: number | null;
      flags: string[];
      sortOrder: number;
    };

    const desired: DesiredServiceLine[] = [];
    for (const customerId of servicedCustomerIds) {
      const term = findGoverningSnowTerm(project(customerId));
      if (!term || term.snowPricing === "flat_rate") continue;

      const customerStops = doneStops.filter(s => s.customerId === customerId);
      let sortOrder = 0;
      for (const stop of customerStops) {
        const works = workByStop.get(stop.id) ?? [];
        for (const work of works) {
          const priced = priceServiceWorkLine({
            method: work.method,
            people: work.people,
            hours: work.hours,
            rates: term.rates,
            stormDate,
          });
          desired.push({
            key: `service:${work.id}`,
            customerId,
            termId: term.termId,
            kind: "service",
            stopWorkId: work.id,
            stopId: stop.id,
            method: work.method,
            rateKey: priced.rateKey,
            description: priced.description,
            detail: priced.detail,
            quantity: priced.quantity,
            unit: priced.unit,
            rateCents: priced.rateCents,
            flags: priced.flags,
            sortOrder: sortOrder++,
          });
        }

        if (stop.iceMeltLbs != null && parseDecimalToHundredths(stop.iceMeltLbs) > 0) {
          const priced = priceIceMeltLine({
            pounds: stop.iceMeltLbs,
            rates: term.rates,
          });
          desired.push({
            key: `ice_melt:${stop.id}`,
            customerId,
            termId: term.termId,
            kind: "ice_melt",
            stopWorkId: null,
            stopId: stop.id,
            method: null,
            rateKey: priced.rateKey,
            description: priced.description,
            detail: priced.detail,
            quantity: priced.quantity,
            unit: priced.unit,
            rateCents: priced.rateCents,
            flags: priced.flags,
            sortOrder: sortOrder++,
          });
        }
      }
    }

    const existingComputed = existing.filter(l => l.kind === "service" || l.kind === "ice_melt");
    const matchedIds = new Set<string>();

    for (const item of desired) {
      const match = existingComputed.find(l =>
        item.kind === "service"
          ? l.kind === "service" && l.stopWorkId === item.stopWorkId
          : l.kind === "ice_melt" && l.stopId === item.stopId,
      );
      if (match) {
        matchedIds.add(match.id);
        if (!match.edited && !isLineInvoiced(match)) {
          await tx.update(snowBillingLines).set({
            termId: item.termId,
            method: item.method,
            rateKey: item.rateKey,
            description: item.description,
            detail: item.detail,
            quantity: item.quantity,
            unit: item.unit,
            rateCents: item.rateCents,
            computedQuantity: item.quantity,
            computedRateCents: item.rateCents,
            flags: item.flags,
            sortOrder: item.sortOrder,
            updatedAt: now,
          }).where(and(eq(snowBillingLines.companyId, companyId), eq(snowBillingLines.id, match.id)));
        } else if (options.dateChanged && match.edited && !isLineInvoiced(match)) {
          const nextFlags = [...new Set([...(match.flags ?? []), "storm_date_changed"])];
          await tx.update(snowBillingLines).set({ flags: nextFlags, updatedAt: now })
            .where(and(eq(snowBillingLines.companyId, companyId), eq(snowBillingLines.id, match.id)));
        }
      } else {
        await tx.insert(snowBillingLines).values({
          companyId,
          snowEventId: event.id,
          customerId: item.customerId,
          termId: item.termId,
          kind: item.kind,
          stopWorkId: item.stopWorkId,
          stopId: item.stopId,
          method: item.method,
          rateKey: item.rateKey,
          description: item.description,
          detail: item.detail,
          quantity: item.quantity,
          unit: item.unit,
          rateCents: item.rateCents,
          computedQuantity: item.quantity,
          computedRateCents: item.rateCents,
          edited: false,
          included: true,
          flags: item.flags,
          sortOrder: item.sortOrder,
        });
      }
    }

    for (const stale of existingComputed) {
      if (!matchedIds.has(stale.id) && !isLineInvoiced(stale)) {
        await tx.delete(snowBillingLines).where(and(
          eq(snowBillingLines.companyId, companyId),
          eq(snowBillingLines.id, stale.id),
        ));
      }
    }
  }

  // Reconcile accumulation check lines
  const existingChecks = existing.filter(l => l.kind === "check");
  const targetCheckCustomerIds = event.accumulationCheckEnabled
    ? contractInputs.customers
      .filter(c => project(c.id)?.coverage.snow)
      .filter(c => event.accumulationCheckScope === "all" || !servicedCustomerIds.has(c.id))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(c => c.id)
    : [];

  const effectiveCheckCents = event.accumulationCheckCents ?? settings.accumulationCheckCents;
  const checkSpec = buildAccumulationCheckLineSpec({
    stormDate,
    rateCents: effectiveCheckCents,
    detail: settings.accumulationCheckDetail,
  });
  const matchedCheckIds = new Set<string>();

  for (let idx = 0; idx < targetCheckCustomerIds.length; idx++) {
    const customerId = targetCheckCustomerIds[idx];
    const match = existingChecks.find(l => l.customerId === customerId);
    if (match) {
      matchedCheckIds.add(match.id);
      if (!match.edited && !isLineInvoiced(match)) {
        await tx.update(snowBillingLines).set({
          description: checkSpec.description,
          detail: checkSpec.detail,
          quantity: checkSpec.quantity,
          unit: checkSpec.unit,
          rateCents: checkSpec.rateCents,
          computedQuantity: checkSpec.quantity,
          computedRateCents: checkSpec.rateCents,
          sortOrder: idx,
          updatedAt: now,
        }).where(and(eq(snowBillingLines.companyId, companyId), eq(snowBillingLines.id, match.id)));
      } else if (options.dateChanged && match.edited && !isLineInvoiced(match)) {
        const nextFlags = [...new Set([...(match.flags ?? []), "storm_date_changed"])];
        await tx.update(snowBillingLines).set({ flags: nextFlags, updatedAt: now })
          .where(and(eq(snowBillingLines.companyId, companyId), eq(snowBillingLines.id, match.id)));
      }
    } else {
      await tx.insert(snowBillingLines).values({
        companyId,
        snowEventId: event.id,
        customerId,
        termId: null,
        kind: "check",
        stopWorkId: null,
        stopId: null,
        method: null,
        rateKey: null,
        description: checkSpec.description,
        detail: checkSpec.detail,
        quantity: checkSpec.quantity,
        unit: checkSpec.unit,
        rateCents: checkSpec.rateCents,
        computedQuantity: checkSpec.quantity,
        computedRateCents: checkSpec.rateCents,
        edited: false,
        included: true,
        flags: [],
        sortOrder: idx,
      });
    }
  }

  for (const stale of existingChecks) {
    if (!matchedCheckIds.has(stale.id) && !isLineInvoiced(stale)) {
      await tx.delete(snowBillingLines).where(and(
        eq(snowBillingLines.companyId, companyId),
        eq(snowBillingLines.id, stale.id),
      ));
    }
  }

  if (options.dateChanged) {
    for (const added of existing.filter(l => l.kind === "added" && !isLineInvoiced(l))) {
      const nextFlags = [...new Set([...(added.flags ?? []), "storm_date_changed"])];
      await tx.update(snowBillingLines).set({ flags: nextFlags, updatedAt: now })
        .where(and(eq(snowBillingLines.companyId, companyId), eq(snowBillingLines.id, added.id)));
    }
  }
}

export async function readStormBillingReview(
  companyId: string,
  eventId: string,
  connection: Connection = db,
): Promise<SnowBillingReviewPayload> {
  const event = await requireStorm(connection, companyId, eventId, false);
  const stormDate = companyToday(event.eventStartDateTime);
  const holidayName = snowHolidayName(stormDate);

  const [doneStops, lines, teams, contractInputs, settings] = await Promise.all([
    connection.select().from(snowRunStops).where(and(
      eq(snowRunStops.companyId, companyId),
      eq(snowRunStops.snowEventId, event.id),
      eq(snowRunStops.status, "done"),
    )).orderBy(asc(snowRunStops.sortOrder), asc(snowRunStops.id)),
    connection.select().from(snowBillingLines).where(and(
      eq(snowBillingLines.companyId, companyId),
      eq(snowBillingLines.snowEventId, event.id),
    )).orderBy(asc(snowBillingLines.sortOrder), asc(snowBillingLines.id)),
    event.seasonId
      ? connection.select({ id: snowTeams.id, name: snowTeams.name }).from(snowTeams).where(and(
        eq(snowTeams.companyId, companyId),
        eq(snowTeams.seasonId, event.seasonId),
      ))
      : Promise.resolve([]),
    loadCustomerContractInputs(connection, companyId, true),
    readSnowBillingSettings(companyId, connection),
  ]);

  const [workRows, liveMap, reviewLogs] = await Promise.all([
    doneStops.length
      ? connection.select().from(snowStopWork).where(and(
        eq(snowStopWork.companyId, companyId),
        inArray(snowStopWork.stopId, doneStops.map(s => s.id)),
      ))
      : Promise.resolve([]),
    loadLiveSnowInvoiceMap(connection, companyId, lines.map(l => l.id)),
    connection
      .select({ text: snowEventLog.text })
      .from(snowEventLog)
      .where(and(eq(snowEventLog.companyId, companyId), eq(snowEventLog.snowEventId, event.id)))
      .orderBy(asc(snowEventLog.at)),
  ]);

  const workByStop = new Map<string, typeof workRows>();
  const workById = new Map<string, (typeof workRows)[number]>();
  for (const row of workRows) {
    const list = workByStop.get(row.stopId) ?? [];
    list.push(row);
    workByStop.set(row.stopId, list);
    workById.set(row.id, row);
  }

  // Extract first recorded original value ("was ...") per customer + method/ice from Review storm log entries.
  const reviewCorrectionByKey = new Map<string, string>();
  const methodLabelsLower: Record<string, string> = {
    hand: "hand shovel",
    snowblower: "snowblower",
    atv: "atv",
    plow: "plow truck",
    skid: "skid loader",
    ice_melt: "ice melt application",
  };
  for (const entry of reviewLogs) {
    if (!entry.text.startsWith("Review: ")) continue;
    const arrowIdx = entry.text.indexOf(" → ");
    if (arrowIdx < 0) continue;
    const left = entry.text.slice("Review: ".length, arrowIdx);
    // Match "{customerName} {label} {oldVal}"
    for (const [key, label] of [...Object.entries(methodLabelsLower), ["ice_melt_lbs", "ice melt"]]) {
      const token = ` ${label} `;
      const idx = left.lastIndexOf(token);
      if (idx > 0) {
        const custName = left.slice(0, idx);
        const oldVal = left.slice(idx + token.length).trim();
        const mapKey = `${custName}::${key}`;
        if (!reviewCorrectionByKey.has(mapKey) && oldVal) {
          reviewCorrectionByKey.set(mapKey, oldVal);
        }
        break;
      }
    }
  }

  const teamNames = new Map(teams.map(t => [t.id, t.name]));
  const customerNames = new Map(contractInputs.customers.map(c => [c.id, c.name]));
  const project = customerContractProjector(contractInputs, stormDate);

  const servicedIds = new Set(doneStops.map(s => s.customerId));
  const nonCheckLines = lines.filter(l => l.kind !== "check").map(l => {
    const dto = toLineDto(l, liveMap.get(l.id));
    const work = l.stopWorkId ? workById.get(l.stopWorkId) : undefined;
    const custName = customerNames.get(l.customerId) ?? "";
    const corrKey = l.kind === "service" && l.method
      ? `${custName}::${l.method}`
      : l.kind === "ice_melt"
        ? `${custName}::ice_melt_lbs`
        : null;
    return {
      ...dto,
      workPeople: work ? work.people : null,
      workHours: work ? Number(work.hours) : null,
      workCorrectedFrom: corrKey ? (reviewCorrectionByKey.get(corrKey) ?? null) : null,
    };
  });
  const checkLines = lines.filter(l => l.kind === "check").map(l => ({
    ...toLineDto(l, liveMap.get(l.id)),
    customerName: customerNames.get(l.customerId) ?? l.customerId,
  })).sort((a, b) => a.customerName.localeCompare(b.customerName) || a.sortOrder - b.sortOrder);

  const groupCustomerIds = new Set<string>([
    ...servicedIds,
    ...nonCheckLines.map(l => l.customerId),
  ]);

  const groups: Omit<SnowBillingCustomerGroup, "guide">[] = [...groupCustomerIds].map(customerId => {
    const term = findGoverningSnowTerm(project(customerId));
    const billingBasis: SnowBillingCustomerGroup["billingBasis"] = !term
      ? "no_contract"
      : term.snowPricing === "flat_rate"
        ? "flat_rate"
        : "time_and_materials";
    const customerLines = nonCheckLines.filter(l => l.customerId === customerId);
    const subtotalCents = customerLines.reduce(
      (sum, l) => sum + (l.included && l.amountCents != null ? l.amountCents : 0),
      0,
    );
    const customerStops = doneStops.filter(s => s.customerId === customerId);
    return {
      customerId,
      customerName: customerNames.get(customerId) ?? customerId,
      termId: term?.termId ?? null,
      seasonLabel: term?.label ?? null,
      termStatus: term?.status ?? null,
      billingBasis,
      serviced: servicedIds.has(customerId),
      teamSummary: formatTeamSummary(customerStops, workByStop, teamNames),
      primaryStopId: customerStops[0]?.id ?? null,
      lines: customerLines,
      subtotalCents,
      missingServices: missingSnowServices(customerId, term,
        lines.some(l => l.customerId === customerId && liveMap.has(l.id)), doneStops, workRows),
    };
  }).sort((a, b) => a.customerName.localeCompare(b.customerName));

  const invoicedCustomerIds = new Set(lines.filter(l => liveMap.has(l.id)).map(l => l.customerId));
  const guides = await readStormGuideChecks(connection, companyId, event, stormDate, settings.guideTolerancePct,
    groups.map(g => ({
      customerId: g.customerId,
      rates: g.billingBasis === "time_and_materials" ? findGoverningSnowTerm(project(g.customerId))!.rates : null,
      billCents: g.subtotalCents,
      lines: g.lines,
      hoursMissing: g.missingServices.length > 0,
      invoiced: invoicedCustomerIds.has(g.customerId),
    })));
  const customerGroups: SnowBillingCustomerGroup[] = groups.map(g => ({ ...g, guide: guides.get(g.customerId) ?? null }));

  const servicedTotalCents = customerGroups.reduce((sum, g) => sum + g.subtotalCents, 0);
  const checksTotalCents = checkLines.reduce(
    (sum, l) => sum + (l.included && l.amountCents != null ? l.amountCents : 0),
    0,
  );
  const includedTotalCents = servicedTotalCents + checksTotalCents;

  const allIncludedLines = [
    ...nonCheckLines.filter(l => l.included),
    ...checkLines.filter(l => l.included),
  ];
  const invoiceableCustomers = new Set(allIncludedLines.map(l => l.customerId));
  const uninvoicedCustomers = new Set(allIncludedLines.filter(l => !l.invoiced).map(l => l.customerId));
  const liveInvoiceIds = new Set([...liveMap.values()].map(r => r.invoiceId));
  const billed = allIncludedLines.length > 0 && allIncludedLines.every(l => {
    const ref = liveMap.get(l.id);
    return !!ref && ref.status === "issued" && ref.deliveryState === "sent";
  });
  const missingRateCount = allIncludedLines.filter(l => l.flags.includes("no_rate") || l.rateCents == null).length;
  const unparsedMinimumCount = allIncludedLines.filter(l => l.flags.includes("minimum_unparsed")).length;
  const holidayApplied = holidayName !== null && nonCheckLines.some(l => l.included && l.kind === "service" && !!l.detail?.includes("Holiday rate"));

  return {
    eventId: event.id,
    stormDate,
    eventStartDateTime: event.eventStartDateTime.toISOString(),
    eventEndDateTime: event.eventEndDateTime ? event.eventEndDateTime.toISOString() : null,
    weatherStatus: (event.weatherStatus ?? "idle") as "idle" | "running" | "done" | "failed",
    weatherStatusAt: event.weatherStatusAt ? event.weatherStatusAt.toISOString() : null,
    holiday: { isHoliday: holidayName !== null, name: holidayName },
    accumulationCheck: {
      enabled: event.accumulationCheckEnabled,
      cents: event.accumulationCheckCents ?? settings.accumulationCheckCents,
      scope: event.accumulationCheckScope,
      defaultCents: settings.accumulationCheckCents,
      defaultDetail: settings.accumulationCheckDetail,
      memo: settings.accumulationCheckMemo,
    },
    customers: customerGroups,
    checks: checkLines,
    summary: {
      includedTotalCents,
      servicedTotalCents,
      checksTotalCents,
      includedChecksCount: checkLines.filter(l => l.included).length,
      totalChecksCount: checkLines.length,
      invoiceableCustomerCount: invoiceableCustomers.size,
      uninvoicedCustomerCount: uninvoicedCustomers.size,
      liveInvoiceCount: liveInvoiceIds.size,
      billed,
      missingRateCount,
      unparsedMinimumCount,
      holidayApplied,
      missingServiceCount: customerGroups.reduce((sum, g) => sum + g.missingServices.length, 0),
      guideReasonNeededCount: customerGroups.filter(g => g.guide?.reasonNeeded).length,
      guideTotalCents: customerGroups.reduce((sum, g) => sum + (g.guide?.guideCents ?? 0), 0),
    },
  };
}

export async function runStormBillingBuild(companyId: string, eventId: string, userId: string): Promise<SnowBillingReviewPayload> {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const event = await requireStorm(tx, companyId, eventId, false);
    await buildStormBillingLines(tx, companyId, event);
    await clearFlippedGuideReasonsTx(tx, companyId, event.id);
    await appendStormLog(tx, companyId, event.id, userId, "Billing lines built from snow contracts");
    return readStormBillingReview(companyId, event.id, tx);
  });
}

function formatStormRangeForLog(start: Date, end: Date | null): string {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Denver",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  return end ? `${fmt.format(start)} – ${fmt.format(end)}` : fmt.format(start);
}

/**
 * Corrects a storm's start/end dates (allowed on locked storms ONLY while no live invoice
 * references any of the storm's billing lines). Recomputes season_id, logs the change,
 * and rebuilds billing lines while preserving edits/adds/unticks and flagging edited lines.
 */
export async function updateStormDates(
  companyId: string,
  eventId: string,
  userId: string,
  input: z.infer<typeof snowEventDatesPatchInput>,
): Promise<SnowBillingReviewPayload> {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const event = await requireStorm(tx, companyId, eventId, false);

    const existingLines = await tx
      .select({ id: snowBillingLines.id })
      .from(snowBillingLines)
      .where(and(eq(snowBillingLines.companyId, companyId), eq(snowBillingLines.snowEventId, event.id)));
    const liveMap = await loadLiveSnowInvoiceMap(tx, companyId, existingLines.map(l => l.id));
    if (liveMap.size > 0) {
      throw new SnowError(409, "Invoices already exist for this storm");
    }

    const nextStart = new Date(input.eventStartDateTime);
    const nextEnd = new Date(input.eventEndDateTime);
    const nextSeasonId = await stormSeason(tx, companyId, nextStart);
    const now = new Date();

    const [updatedEvent] = await tx
      .update(snowEvents)
      .set({
        eventStartDateTime: nextStart,
        eventEndDateTime: nextEnd,
        seasonId: nextSeasonId ?? null,
        updatedAt: now,
      })
      .where(eventScope(companyId, event.id))
      .returning();

    const oldRange = formatStormRangeForLog(event.eventStartDateTime, event.eventEndDateTime);
    const newRange = formatStormRangeForLog(nextStart, nextEnd);
    await appendStormLog(
      tx,
      companyId,
      event.id,
      userId,
      `Storm dates changed from ${oldRange} to ${newRange} — ${input.reason}`,
    );

    await buildStormBillingLines(tx, companyId, updatedEvent, { dateChanged: true });
    await clearFlippedGuideReasonsTx(tx, companyId, event.id);
    return readStormBillingReview(companyId, event.id, tx);
  });
}

export async function patchStormBillingLine(
  companyId: string,
  eventId: string,
  lineId: string,
  input: z.infer<typeof snowBillingLinePatchInput>,
): Promise<SnowBillingLineDto> {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    await requireStorm(tx, companyId, eventId, false);
    const scope = and(
      eq(snowBillingLines.companyId, companyId),
      eq(snowBillingLines.snowEventId, eventId),
      eq(snowBillingLines.id, lineId),
    );
    const [existing] = await tx.select().from(snowBillingLines).where(scope).for("update");
    if (!existing) throw new SnowError(404, "Billing line not found");
    const liveMap = await loadLiveSnowInvoiceMap(tx, companyId, [existing.id]);
    if (liveMap.has(existing.id)) {
      throw new SnowError(409, "This billing line is already on a live invoice. Void or cancel the invoice first.");
    }

    // SB4d: Direct quantity editing is refused on computed service/ice_melt lines.
    if (input.quantity !== undefined && (existing.kind === "service" || existing.kind === "ice_melt")) {
      throw new SnowError(409, "Change people, hours or pounds instead");
    }

    const nextQuantity = input.quantity !== undefined
      ? formatHundredthsDb(parseDecimalToHundredths(input.quantity))
      : existing.quantity;
    const nextRateCents = input.rateCents !== undefined ? input.rateCents : existing.rateCents;
    const nextDescription = input.description !== undefined ? input.description : existing.description;
    const nextIncluded = input.included !== undefined ? input.included : existing.included;

    const nextEdited = existing.kind === "added"
      ? false
      : (existing.computedQuantity != null && nextQuantity !== existing.computedQuantity)
        || nextRateCents !== existing.computedRateCents;

    const shouldClearDateFlag =
      input.dismissFlag === "storm_date_changed" ||
      input.quantity !== undefined ||
      input.rateCents !== undefined ||
      input.description !== undefined;
    let nextFlags = existing.flags.filter(f => f !== "no_rate" && (!shouldClearDateFlag || f !== "storm_date_changed"));
    if (nextRateCents == null && existing.kind !== "added") {
      nextFlags = [...nextFlags, "no_rate"];
    }

    const [updated] = await tx.update(snowBillingLines).set({
      quantity: nextQuantity,
      rateCents: nextRateCents,
      description: nextDescription,
      included: nextIncluded,
      edited: nextEdited,
      flags: nextFlags,
      updatedAt: new Date(),
    }).where(scope).returning();

    await clearFlippedGuideReasonsTx(tx, companyId, eventId);
    return toLineDto(updated);
  });
}

const REVIEW_METHOD_LOG_LABELS: Record<string, string> = {
  hand: "hand shovel",
  snowblower: "snowblower",
  atv: "atv",
  plow: "plow truck",
  skid: "skid loader",
  ice_melt: "ice melt application",
};

async function resolveActorShortName(tx: AppTransaction, userId: string): Promise<string> {
  const [u] = await tx.select({ name: users.name }).from(users).where(eq(users.id, userId));
  const full = u?.name?.trim() || "Office";
  return full.split(/\s+/)[0] || full;
}

async function assertCustomerHasNoLiveInvoiceTx(
  tx: AppTransaction,
  companyId: string,
  eventId: string,
  customerId: string,
): Promise<void> {
  const customerLines = await tx
    .select({ id: snowBillingLines.id })
    .from(snowBillingLines)
    .where(and(
      eq(snowBillingLines.companyId, companyId),
      eq(snowBillingLines.snowEventId, eventId),
      eq(snowBillingLines.customerId, customerId),
    ));
  if (customerLines.length === 0) return;
  const liveMap = await loadLiveSnowInvoiceMap(tx, companyId, customerLines.map(l => l.id));
  if (liveMap.size > 0) {
    throw new SnowError(409, "This billing line is already on a live invoice. Void or cancel the invoice first.");
  }
}

/**
 * SB4d: Rebuilds a single serviced customer's computed billing lines (service & ice_melt) from
 * snow_stop_work + snow_run_stops.ice_melt_lbs inside the caller's transaction.
 * Preserves hand-edited rates while regenerating quantity, minimums, description, detail, and computed_*.
 * Leaves added and check lines untouched.
 */
async function rebuildCustomerComputedLinesTx(
  tx: AppTransaction,
  companyId: string,
  event: SnowEvent,
  customerId: string,
  now: Date = new Date(),
): Promise<void> {
  const stormDate = companyToday(event.eventStartDateTime);
  const doneStops = await tx
    .select()
    .from(snowRunStops)
    .where(and(
      eq(snowRunStops.companyId, companyId),
      eq(snowRunStops.snowEventId, event.id),
      eq(snowRunStops.customerId, customerId),
      eq(snowRunStops.status, "done"),
    ))
    .orderBy(asc(snowRunStops.sortOrder), asc(snowRunStops.id));

  const workRows = doneStops.length > 0
    ? await tx
      .select()
      .from(snowStopWork)
      .where(and(
        eq(snowStopWork.companyId, companyId),
        inArray(snowStopWork.stopId, doneStops.map(s => s.id)),
      ))
      .orderBy(asc(snowStopWork.method), asc(snowStopWork.id))
    : [];

  const workByStop = new Map<string, typeof workRows>();
  for (const row of workRows) {
    const list = workByStop.get(row.stopId) ?? [];
    list.push(row);
    workByStop.set(row.stopId, list);
  }

  const contractInputs = await loadCustomerContractInputs(tx, companyId, true);
  const project = customerContractProjector(contractInputs, stormDate);
  const term = findGoverningSnowTerm(project(customerId));

  const existingComputed = await tx
    .select()
    .from(snowBillingLines)
    .where(and(
      eq(snowBillingLines.companyId, companyId),
      eq(snowBillingLines.snowEventId, event.id),
      eq(snowBillingLines.customerId, customerId),
      inArray(snowBillingLines.kind, ["service", "ice_melt"]),
    ))
    .for("update");

  type DesiredLine = {
    kind: "service" | "ice_melt";
    stopWorkId: string | null;
    stopId: string;
    method: "hand" | "snowblower" | "atv" | "plow" | "skid" | "ice_melt" | null;
    rateKey: string;
    description: string;
    detail: string;
    quantity: string;
    unit: string;
    rateCents: number | null;
    flags: string[];
    sortOrder: number;
  };

  const desired: DesiredLine[] = [];
  if (term && term.snowPricing !== "flat_rate") {
    let sortOrder = 0;
    for (const stop of doneStops) {
      const works = workByStop.get(stop.id) ?? [];
      for (const work of works) {
        const priced = priceServiceWorkLine({
          method: work.method,
          people: work.people,
          hours: work.hours,
          rates: term.rates,
          stormDate,
        });
        desired.push({
          kind: "service",
          stopWorkId: work.id,
          stopId: stop.id,
          method: work.method,
          rateKey: priced.rateKey,
          description: priced.description,
          detail: priced.detail,
          quantity: priced.quantity,
          unit: priced.unit,
          rateCents: priced.rateCents,
          flags: priced.flags,
          sortOrder: sortOrder++,
        });
      }
      if (stop.iceMeltLbs != null && parseDecimalToHundredths(stop.iceMeltLbs) > 0) {
        const priced = priceIceMeltLine({
          pounds: stop.iceMeltLbs,
          rates: term.rates,
        });
        desired.push({
          kind: "ice_melt",
          stopWorkId: null,
          stopId: stop.id,
          method: null,
          rateKey: priced.rateKey,
          description: priced.description,
          detail: priced.detail,
          quantity: priced.quantity,
          unit: priced.unit,
          rateCents: priced.rateCents,
          flags: priced.flags,
          sortOrder: sortOrder++,
        });
      }
    }
  }

  const matchedIds = new Set<string>();
  for (const item of desired) {
    const match = existingComputed.find(l =>
      item.kind === "service"
        ? l.kind === "service" && l.stopWorkId === item.stopWorkId
        : l.kind === "ice_melt" && l.stopId === item.stopId,
    );
    if (match) {
      matchedIds.add(match.id);
      const rateWasEdited = match.rateCents !== match.computedRateCents;
      const finalRateCents = rateWasEdited ? match.rateCents : item.rateCents;
      const nextFlags = item.flags.filter(f => f !== "no_rate");
      if (finalRateCents == null) nextFlags.push("no_rate");
      await tx
        .update(snowBillingLines)
        .set({
          termId: term?.termId ?? null,
          method: item.method,
          rateKey: item.rateKey,
          description: item.description,
          detail: item.detail,
          quantity: item.quantity,
          unit: item.unit,
          rateCents: finalRateCents,
          computedQuantity: item.quantity,
          computedRateCents: item.rateCents,
          edited: finalRateCents !== item.rateCents,
          flags: nextFlags,
          sortOrder: item.sortOrder,
          updatedAt: now,
        })
        .where(and(eq(snowBillingLines.companyId, companyId), eq(snowBillingLines.id, match.id)));
    } else {
      await tx.insert(snowBillingLines).values({
        companyId,
        snowEventId: event.id,
        customerId,
        termId: term?.termId ?? null,
        kind: item.kind,
        stopWorkId: item.stopWorkId,
        stopId: item.stopId,
        method: item.method,
        rateKey: item.rateKey,
        description: item.description,
        detail: item.detail,
        quantity: item.quantity,
        unit: item.unit,
        rateCents: item.rateCents,
        computedQuantity: item.quantity,
        computedRateCents: item.rateCents,
        edited: false,
        included: true,
        flags: item.flags,
        sortOrder: item.sortOrder,
      });
    }
  }

  for (const stale of existingComputed) {
    if (!matchedIds.has(stale.id)) {
      await tx
        .delete(snowBillingLines)
        .where(and(eq(snowBillingLines.companyId, companyId), eq(snowBillingLines.id, stale.id)));
    }
  }
}

export async function patchStormReviewWork(
  companyId: string,
  eventId: string,
  userId: string,
  stopWorkId: string,
  input: z.infer<typeof snowReviewWorkPatchInput>,
): Promise<SnowBillingReviewPayload> {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const event = await requireStorm(tx, companyId, eventId, false);

    const [work] = await tx
      .select()
      .from(snowStopWork)
      .where(and(eq(snowStopWork.companyId, companyId), eq(snowStopWork.id, stopWorkId)))
      .for("update");
    if (!work) throw new SnowError(404, "Work entry not found");

    const [stop] = await tx
      .select()
      .from(snowRunStops)
      .where(and(
        eq(snowRunStops.companyId, companyId),
        eq(snowRunStops.snowEventId, event.id),
        eq(snowRunStops.id, work.stopId),
      ))
      .for("update");
    if (!stop || stop.status !== "done") {
      throw new SnowError(404, "Completed stop not found on this storm");
    }

    await assertCustomerHasNoLiveInvoiceTx(tx, companyId, event.id, stop.customerId);

    const nextPeople = input.people ?? work.people;
    const nextHours = input.hours ?? Number(work.hours);
    const now = new Date();

    await tx
      .update(snowStopWork)
      .set({
        people: nextPeople,
        hours: nextHours,
        updatedAt: now,
      })
      .where(and(eq(snowStopWork.companyId, companyId), eq(snowStopWork.id, work.id)));

    const [[cust], actor] = await Promise.all([
      tx.select({ name: customers.name }).from(customers).where(and(eq(customers.companyId, companyId), eq(customers.id, stop.customerId))),
      resolveActorShortName(tx, userId),
    ]);
    const custName = cust?.name ?? stop.customerId;
    const methodLabel = REVIEW_METHOD_LOG_LABELS[work.method] ?? work.method;
    const oldHoursStr = formatQuantityDisplay(work.hours);
    const newHoursStr = formatQuantityDisplay(nextHours);
    const oldDesc = work.method === "hand" ? `${work.people} × ${oldHoursStr} hr` : `${oldHoursStr} hr`;
    const newDesc = work.method === "hand" ? `${nextPeople} × ${newHoursStr} hr` : `${newHoursStr} hr`;
    await appendStormLog(
      tx,
      companyId,
      event.id,
      userId,
      `Review: ${custName} ${methodLabel} ${oldDesc} → ${newDesc} (${actor})`,
    );

    await rebuildCustomerComputedLinesTx(tx, companyId, event, stop.customerId, now);
    await regenerateCustomerStormSummaryTx(tx, companyId, event.id, stop.customerId, now);
    await clearFlippedGuideReasonsTx(tx, companyId, event.id);
    return readStormBillingReview(companyId, event.id, tx);
  });
}

export async function patchStormReviewIce(
  companyId: string,
  eventId: string,
  userId: string,
  stopId: string,
  input: z.infer<typeof snowReviewIcePatchInput>,
): Promise<SnowBillingReviewPayload> {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const event = await requireStorm(tx, companyId, eventId, false);

    const [stop] = await tx
      .select()
      .from(snowRunStops)
      .where(and(
        eq(snowRunStops.companyId, companyId),
        eq(snowRunStops.snowEventId, event.id),
        eq(snowRunStops.id, stopId),
      ))
      .for("update");
    if (!stop || stop.status !== "done") {
      throw new SnowError(404, "Completed stop not found on this storm");
    }

    await assertCustomerHasNoLiveInvoiceTx(tx, companyId, event.id, stop.customerId);

    const oldLbs = stop.iceMeltLbs != null ? Number(stop.iceMeltLbs) : 0;
    const nextLbsStr = input.lbs > 0 ? formatHundredthsDb(parseDecimalToHundredths(input.lbs)) : null;
    const now = new Date();

    await tx
      .update(snowRunStops)
      .set({ iceMeltLbs: nextLbsStr, updatedAt: now })
      .where(and(eq(snowRunStops.companyId, companyId), eq(snowRunStops.id, stop.id)));

    const [[cust], actor] = await Promise.all([
      tx.select({ name: customers.name }).from(customers).where(and(eq(customers.companyId, companyId), eq(customers.id, stop.customerId))),
      resolveActorShortName(tx, userId),
    ]);
    const custName = cust?.name ?? stop.customerId;
    await appendStormLog(
      tx,
      companyId,
      event.id,
      userId,
      `Review: ${custName} ice melt ${formatQuantityDisplay(oldLbs)} lb → ${formatQuantityDisplay(input.lbs)} lb (${actor})`,
    );

    await rebuildCustomerComputedLinesTx(tx, companyId, event, stop.customerId, now);
    await regenerateCustomerStormSummaryTx(tx, companyId, event.id, stop.customerId, now);
    await clearFlippedGuideReasonsTx(tx, companyId, event.id);
    return readStormBillingReview(companyId, event.id, tx);
  });
}

export async function addStormReviewWork(
  companyId: string,
  eventId: string,
  userId: string,
  input: z.infer<typeof snowReviewWorkCreateInput>,
): Promise<SnowBillingReviewPayload> {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const event = await requireStorm(tx, companyId, eventId, false);

    const [stop] = await tx
      .select()
      .from(snowRunStops)
      .where(and(
        eq(snowRunStops.companyId, companyId),
        eq(snowRunStops.snowEventId, event.id),
        eq(snowRunStops.id, input.stopId),
      ))
      .for("update");
    if (!stop || stop.status !== "done") {
      throw new SnowError(404, "Completed stop not found on this storm");
    }

    await assertCustomerHasNoLiveInvoiceTx(tx, companyId, event.id, stop.customerId);

    const now = new Date();
    await tx.insert(snowStopWork).values({
      companyId,
      stopId: stop.id,
      method: input.method,
      people: input.people,
      hours: input.hours,
      createdById: userId,
    });

    const [[cust], actor] = await Promise.all([
      tx.select({ name: customers.name }).from(customers).where(and(eq(customers.companyId, companyId), eq(customers.id, stop.customerId))),
      resolveActorShortName(tx, userId),
    ]);
    const custName = cust?.name ?? stop.customerId;
    const methodLabel = REVIEW_METHOD_LOG_LABELS[input.method] ?? input.method;
    const hrsStr = formatQuantityDisplay(input.hours);
    await appendStormLog(
      tx,
      companyId,
      event.id,
      userId,
      `Review: ${custName} added ${methodLabel} ${input.people} × ${hrsStr} hr (${actor})`,
    );

    await rebuildCustomerComputedLinesTx(tx, companyId, event, stop.customerId, now);
    await regenerateCustomerStormSummaryTx(tx, companyId, event.id, stop.customerId, now);
    await clearFlippedGuideReasonsTx(tx, companyId, event.id);
    return readStormBillingReview(companyId, event.id, tx);
  });
}

/** Review drops a service nobody performed. Recorded work is never removed this way. */
export async function dropStormReviewService(
  companyId: string,
  eventId: string,
  userId: string,
  stopId: string,
  method: string,
): Promise<SnowBillingReviewPayload> {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const event = await requireStorm(tx, companyId, eventId, false);

    const [stop] = await tx
      .select()
      .from(snowRunStops)
      .where(and(
        eq(snowRunStops.companyId, companyId),
        eq(snowRunStops.snowEventId, event.id),
        eq(snowRunStops.id, stopId),
      ))
      .for("update");
    if (!stop || stop.status !== "done") {
      throw new SnowError(404, "Completed stop not found on this storm");
    }

    await assertCustomerHasNoLiveInvoiceTx(tx, companyId, event.id, stop.customerId);

    if (!stop.methods.includes(method)) throw new SnowError(404, "That service is not on this stop");
    const workScope = and(eq(snowStopWork.companyId, companyId), eq(snowStopWork.stopId, stop.id));
    const work = await tx.select().from(snowStopWork).where(workScope).for("update");
    if (isServiceRecorded({ work, iceMeltLbs: stop.iceMeltLbs }, method)) {
      throw new SnowError(409, "This service has hours or pounds recorded and cannot be dropped");
    }
    if (stop.methods.length === 1) {
      throw new SnowError(409, "This is the only service on the stop. Enter its hours instead.");
    }

    const now = new Date();
    await tx
      .update(snowRunStops)
      .set({ methods: stop.methods.filter(m => m !== method), updatedAt: now })
      .where(and(eq(snowRunStops.companyId, companyId), eq(snowRunStops.id, stop.id)));
    const row = work.find(w => w.method === method);
    if (row) await tx.delete(snowStopWork).where(and(workScope, eq(snowStopWork.id, row.id)));

    const [[cust], actor] = await Promise.all([
      tx.select({ name: customers.name }).from(customers).where(and(eq(customers.companyId, companyId), eq(customers.id, stop.customerId))),
      resolveActorShortName(tx, userId),
    ]);
    await appendStormLog(
      tx,
      companyId,
      event.id,
      userId,
      `Review: ${cust?.name ?? stop.customerId} removed ${REVIEW_METHOD_LOG_LABELS[method] ?? method} (${actor})`,
    );

    await syncImpactsFromRunSheet(tx, companyId, event.id);
    await rebuildCustomerComputedLinesTx(tx, companyId, event, stop.customerId, now);
    await regenerateCustomerStormSummaryTx(tx, companyId, event.id, stop.customerId, now);
    await clearFlippedGuideReasonsTx(tx, companyId, event.id);
    return readStormBillingReview(companyId, event.id, tx);
  });
}

export async function addStormBillingLine(
  companyId: string,
  eventId: string,
  userId: string,
  input: z.infer<typeof snowBillingLineCreateInput>,
): Promise<SnowBillingLineDto> {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    await requireStorm(tx, companyId, eventId, false);
    const [customer] = await tx.select({ id: customers.id, name: customers.name }).from(customers).where(and(
      eq(customers.companyId, companyId),
      eq(customers.id, input.customerId),
    ));
    if (!customer) throw new SnowError(422, "Property not found in this company");

    const existing = await tx.select({ sortOrder: snowBillingLines.sortOrder }).from(snowBillingLines).where(and(
      eq(snowBillingLines.companyId, companyId),
      eq(snowBillingLines.snowEventId, eventId),
      eq(snowBillingLines.customerId, customer.id),
    ));
    const nextSortOrder = Math.max(-1, ...existing.map(l => l.sortOrder)) + 1;
    const qty = formatHundredthsDb(parseDecimalToHundredths(input.quantity));

    const [created] = await tx.insert(snowBillingLines).values({
      companyId,
      snowEventId: eventId,
      customerId: customer.id,
      termId: null,
      kind: "added",
      stopWorkId: null,
      stopId: null,
      method: null,
      rateKey: null,
      description: input.description,
      detail: input.detail ?? null,
      quantity: qty,
      unit: input.unit,
      rateCents: input.rateCents,
      computedQuantity: null,
      computedRateCents: null,
      edited: false,
      included: true,
      flags: [],
      sortOrder: nextSortOrder,
    }).returning();

    await appendStormLog(tx, companyId, eventId, userId, `${customer.name} \u00b7 added billing line "${input.description}"`);
    await clearFlippedGuideReasonsTx(tx, companyId, eventId);
    return toLineDto(created);
  });
}

export async function deleteStormBillingLine(
  companyId: string,
  eventId: string,
  lineId: string,
  userId: string,
): Promise<void> {
  await db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    await requireStorm(tx, companyId, eventId, false);
    const scope = and(
      eq(snowBillingLines.companyId, companyId),
      eq(snowBillingLines.snowEventId, eventId),
      eq(snowBillingLines.id, lineId),
    );
    const [existing] = await tx.select().from(snowBillingLines).where(scope).for("update");
    if (!existing) throw new SnowError(404, "Billing line not found");
    const liveMap = await loadLiveSnowInvoiceMap(tx, companyId, [existing.id]);
    if (liveMap.has(existing.id)) {
      throw new SnowError(409, "This billing line is already on a live invoice. Void or cancel the invoice first.");
    }
    if (existing.kind !== "added") {
      throw new SnowError(422, "Only added lines can be removed; exclude or edit computed lines instead");
    }
    await tx.delete(snowBillingLines).where(scope);
    await appendStormLog(tx, companyId, eventId, userId, `Removed added billing line "${existing.description}"`);
    await clearFlippedGuideReasonsTx(tx, companyId, eventId);
  });
}

const NO_GUIDE_ANSWER = { reason: null, reasonNote: null, reasonDirection: null, printOnInvoice: false };

/** A reason given for "above" never carries over to "below", or the other way. */
async function clearFlippedGuideReasonsTx(tx: AppTransaction, companyId: string, eventId: string): Promise<void> {
  const scope = and(eq(snowGuideChecks.companyId, companyId), eq(snowGuideChecks.snowEventId, eventId));
  const rows = await tx.select().from(snowGuideChecks).where(scope);
  if (!rows.some(r => r.reasonDirection)) return;
  const review = await readStormBillingReview(companyId, eventId, tx);
  for (const row of rows) {
    const guide = review.customers.find(g => g.customerId === row.customerId)?.guide;
    if (!row.reasonDirection || !guide || guide.invoiced) continue;
    if ((guide.status === "above" || guide.status === "below") && guide.status !== row.reasonDirection) {
      await tx.update(snowGuideChecks).set({ ...NO_GUIDE_ANSWER, updatedAt: new Date() })
        .where(and(scope, eq(snowGuideChecks.customerId, row.customerId)));
    }
  }
}

/** SG3: the office's level, reason, note and print choice. Never touches a billing line. */
export async function saveStormGuideCheck(
  companyId: string,
  eventId: string,
  userId: string,
  customerId: string,
  input: SnowGuideCheckInput,
): Promise<SnowBillingReviewPayload> {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const event = await requireStorm(tx, companyId, eventId, false);
    let review = await readStormBillingReview(companyId, event.id, tx);
    let group = review.customers.find(g => g.customerId === customerId);
    if (!group) throw new SnowError(404, "Property not found on this storm");
    await assertCustomerHasNoLiveInvoiceTx(tx, companyId, event.id, customerId);
    if (!group.guide) throw new SnowError(422, "No storm guide applies to this property");

    const scope = and(eq(snowGuideChecks.companyId, companyId), eq(snowGuideChecks.snowEventId, event.id),
      eq(snowGuideChecks.customerId, customerId));
    const [row] = await tx.select().from(snowGuideChecks).where(scope).for("update");
    const write = async (fields: Partial<typeof snowGuideChecks.$inferInsert>) => {
      const values = { ...fields, updatedById: userId, updatedAt: new Date() };
      await tx.insert(snowGuideChecks).values({ companyId, snowEventId: event.id, customerId, ...values })
        .onConflictDoUpdate({ target: [snowGuideChecks.snowEventId, snowGuideChecks.customerId], set: values });
    };
    // The level changes what the bill is compared with, so it is saved and compared first.
    if (input.level !== undefined) {
      await write({ level: input.level });
      review = await readStormBillingReview(companyId, event.id, tx);
      group = review.customers.find(g => g.customerId === customerId)!;
    }
    const status = group.guide?.status;
    const outside = status === "above" || status === "below" ? status : null;

    const flipped = !!outside && !!row?.reasonDirection && row.reasonDirection !== outside;
    const next = flipped || !row ? { ...NO_GUIDE_ANSWER } : {
      reason: row.reason, reasonNote: row.reasonNote, reasonDirection: row.reasonDirection, printOnInvoice: row.printOnInvoice,
    };
    if ((input.reason || input.note) && !outside) {
      throw new SnowError(422, "A reason is only needed when the bill is above or below the guide");
    }
    if (input.reason === "less_work" && outside !== "below") {
      throw new SnowError(422, "Less work or a faster crew only applies when the bill is below the guide");
    }
    if (input.printOnInvoice && outside !== "above") {
      throw new SnowError(422, "The customer can only be told when the bill is above the guide");
    }
    if (input.reason !== undefined) next.reason = input.reason;
    if (input.note !== undefined) next.reasonNote = input.note || null;
    if (input.reason || input.note) next.reasonDirection = outside;
    if (input.printOnInvoice !== undefined) next.printOnInvoice = input.printOnInvoice;
    if (input.reason === null) next.printOnInvoice = false;
    await write(next);

    const changes = [
      input.level !== undefined ? `level ${input.level ?? "automatic"}` : null,
      input.reason !== undefined ? `reason ${SNOW_GUIDE_REASONS.find(r => r.key === input.reason)?.label ?? "cleared"}` : null,
      input.note !== undefined ? (input.note ? `note "${input.note}"` : "note cleared") : null,
      input.printOnInvoice !== undefined ? `tell the customer ${input.printOnInvoice ? "on" : "off"}` : null,
    ].filter(Boolean).join(", ");
    const actor = await resolveActorShortName(tx, userId);
    await appendStormLog(tx, companyId, event.id, userId,
      `Storm guide: ${group.customerName} ${changes || "saved"} (${actor})`);
    return readStormBillingReview(companyId, event.id, tx);
  });
}

/** SB3: Atomically create (or append to) one SN standalone draft per customer with
 *  included, priced, uninvoiced storm billing lines. Fails whole with 409 if any
 *  included line has no rate. */
export async function createStormInvoices(
  companyId: string,
  eventId: string,
  userId: string,
): Promise<CreateStormInvoicesResult> {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const [event] = await tx
      .select()
      .from(snowEvents)
      .where(eventScope(companyId, eventId))
      .for("update");
    if (!event) throw new SnowError(404, "Snow event not found");

    const lines = await tx
      .select()
      .from(snowBillingLines)
      .where(and(
        eq(snowBillingLines.companyId, companyId),
        eq(snowBillingLines.snowEventId, event.id),
      ))
      .orderBy(asc(snowBillingLines.sortOrder), asc(snowBillingLines.id))
      .for("update");

    const included = lines.filter(l => l.included);
    const unpriced = included.filter(l => l.rateCents == null);
    if (unpriced.length > 0) {
      const missingCustomerIds = [...new Set(unpriced.map(l => l.customerId))];
      const missingCustomers = await tx
        .select({ id: customers.id, name: customers.name })
        .from(customers)
        .where(and(eq(customers.companyId, companyId), inArray(customers.id, missingCustomerIds)));
      const names = missingCustomers.map(c => c.name).sort((a, b) => a.localeCompare(b));
      throw new SnowError(
        409,
        `Cannot create invoices: missing rates for ${names.join(", ")}. Fix them on Review first.`,
      );
    }

    const liveMap = await loadLiveSnowInvoiceMap(tx, companyId, lines.map(l => l.id));
    const review = await readStormBillingReview(companyId, event.id, tx);
    const hoursMissing = review.customers.filter(g => g.missingServices.length > 0).map(g => g.customerName);
    if (hoursMissing.length > 0) {
      throw new SnowError(409, `Cannot create invoices: hours missing for ${hoursMissing.join(", ")}. Fix them on Review first.`);
    }
    const uninvoiced = included.filter(l => !liveMap.has(l.id));
    if (!uninvoiced.length) {
      return { created: 0, appended: 0, invoiceIds: [] };
    }
    const guideByCustomer = new Map(review.customers.map(g => [g.customerId, g.guide]));
    const reasonMissing = review.customers
      .filter(g => g.guide?.reasonNeeded && uninvoiced.some(l => l.customerId === g.customerId))
      .map(g => g.customerName);
    if (reasonMissing.length > 0) {
      throw new SnowError(409, `Cannot create invoices: a storm guide reason is needed for ${reasonMissing.join(", ")}. Add it on Review first.`);
    }

    // Group uninvoiced lines by customer and sort deterministically by customer name.
    const customerIds = [...new Set(uninvoiced.map(l => l.customerId))];
    const customerRows = await tx
      .select({ id: customers.id, name: customers.name })
      .from(customers)
      .where(and(eq(customers.companyId, companyId), inArray(customers.id, customerIds)))
      .orderBy(asc(customers.name), asc(customers.id))
      .for("share");

    const existingDraftByCustomer = new Map<string, string>();
    for (const ref of liveMap.values()) {
      if (ref.status === "draft" && !existingDraftByCustomer.has(ref.customerId)) {
        existingDraftByCustomer.set(ref.customerId, ref.invoiceId);
      }
    }

    const stormDate = companyToday(event.eventStartDateTime);
    const dateLabel = formatStormDateLabel(stormDate);
    const [settings, weather, stormPhotos, doneStops, activeKeys] = await Promise.all([
      readSnowBillingSettings(companyId, tx),
      tx.select().from(snowStormWeather).where(and(
        eq(snowStormWeather.companyId, companyId), eq(snowStormWeather.snowEventId, event.id))),
      tx.select().from(snowStormPhotos).where(and(
        eq(snowStormPhotos.companyId, companyId), eq(snowStormPhotos.snowEventId, event.id))),
      tx.select({ customerId: snowRunStops.customerId }).from(snowRunStops).where(and(
        eq(snowRunStops.companyId, companyId),
        eq(snowRunStops.snowEventId, event.id),
        eq(snowRunStops.status, "done"),
      )),
      activePostingKeySet(companyId, tx),
    ]);
    const iceMeltCategory: InvoiceCategory = activeKeys.has("snow_materials") ? "snow_materials" : "snow_services";
    const doneStopCustomerIds = new Set(doneStops.map(s => s.customerId));
    const photoByCustomer = new Map(stormPhotos.map(p => [p.customerId, p]));
    const sourceSummary = event.eventName ? `Snow \u00b7 ${event.eventName}` : `Snow \u00b7 ${dateLabel}`;
    const sourceLabel = event.eventName || `Snow \u00b7 ${dateLabel}`;

    let created = 0;
    let appended = 0;
    const invoiceIds: string[] = [];

    for (const customer of customerRows) {
      const groupLines = uninvoiced.filter(l => l.customerId === customer.id);
      if (!groupLines.length) continue;

      for (const line of groupLines) {
        if (parseDecimalToHundredths(line.quantity) <= 0) {
          throw new SnowError(
            409,
            `Cannot create invoices: ${customer.name} has a zero-quantity line ("${line.description}"). Fix or exclude it on Review first.`,
          );
        }
      }

      const existingDraftId = existingDraftByCustomer.get(customer.id);
      let invoiceId: string;

      if (existingDraftId) {
        invoiceId = existingDraftId;
        appended++;
      } else {
        const allCustomerLines = lines.filter(l => l.customerId === customer.id);
        const isServiced =
          doneStopCustomerIds.has(customer.id) ||
          allCustomerLines.some(l => l.kind === "service" || l.kind === "ice_melt");
        const onlyChecks = !isServiced;
        const title = onlyChecks
          ? `Accumulation check \u2013 ${dateLabel}`
          : `Snow service \u2013 ${dateLabel}`;
        const guide = guideByCustomer.get(customer.id);
        // A new draft freezes what the bill was compared with.
        const priced = guide?.guideCents != null;
        const frozen = {
          frozenBand: priced ? guide.band : null,
          frozenLevel: priced ? guide.level : null,
          frozenPriceCents: priced ? guide.guideCents : null,
          frozenLowCents: priced ? guide.lowCents : null,
          frozenHighCents: priced ? guide.highCents : null,
          frozenAt: priced ? new Date() : null,
        };
        if (priced) {
          await tx.insert(snowGuideChecks)
            .values({ companyId, snowEventId: event.id, customerId: customer.id, ...frozen, updatedById: userId })
            .onConflictDoUpdate({ target: [snowGuideChecks.snowEventId, snowGuideChecks.customerId], set: frozen });
        } else {
          // Drop values frozen by an earlier, since voided, invoice.
          await tx.update(snowGuideChecks).set(frozen).where(and(eq(snowGuideChecks.companyId, companyId),
            eq(snowGuideChecks.snowEventId, event.id), eq(snowGuideChecks.customerId, customer.id)));
        }

        const [counter] = await tx
          .insert(invoiceNumberSequences)
          .values({ companyId, prefix: "SN", nextValue: 1001 })
          .onConflictDoUpdate({
            target: [invoiceNumberSequences.companyId, invoiceNumberSequences.prefix],
            set: { nextValue: sql`${invoiceNumberSequences.nextValue} + 1` },
          })
          .returning();

        const [invoice] = await tx
          .insert(invoices)
          .values({
            companyId,
            customerId: customer.id,
            invoicePrefix: "SN",
            invoiceSeq: counter.nextValue,
            kind: "standalone",
            title,
            memo: [
              onlyChecks
                ? settings.accumulationCheckMemo
                : weather.find(w => w.customerId === customer.id)?.summaryText,
              guide?.printOnInvoice ? guide.sentence : null,
            ].filter(Boolean).join("\n\n") || null,
            txnDate: stormDate,
            sourceSummary,
            createdById: userId,
          })
          .returning();

        await tx.insert(invoiceEvents).values({
          companyId,
          invoiceId: invoice.id,
          revision: invoice.revision,
          actorId: userId,
          kind: "created",
          detail: { source: "snow_storm", snowEventId: event.id },
        });

        invoiceId = invoice.id;
        created++;
      }

      await mutateDraft(companyId, invoiceId, async ({ tx: innerTx, invoice }) => {
        const [last] = await innerTx
          .select({ order: sql<number>`coalesce(max(${invoiceLines.displayOrder}), -1)` })
          .from(invoiceLines)
          .where(and(eq(invoiceLines.companyId, companyId), eq(invoiceLines.invoiceId, invoice.id)));

        await innerTx.insert(invoiceLines).values(groupLines.map((line, i) => {
          const isContractRate = (line.kind === "service" || line.kind === "ice_melt") && !!line.rateKey;
          const description = line.detail?.trim()
            ? `${line.description} \u2014 ${line.detail.trim()}`
            : line.description;
          return {
            companyId,
            invoiceId: invoice.id,
            displayOrder: last.order + i + 1,
            category: line.kind === "ice_melt" ? iceMeltCategory : ("snow_services" as const),
            reportCategory: SNOW_REPORT_CATEGORIES[line.kind],
            description,
            quantity: line.quantity,
            unit: line.unit,
            rateCents: line.rateCents,
            amountCents: invoiceLineAmount(line.quantity, line.rateCents),
            rateKey: line.rateKey,
            termId: line.termId,
            rateSource: (isContractRate ? "contract" : "manual") as "contract" | "manual",
            resolvedRateCents: line.computedRateCents ?? line.rateCents,
            sourceType: "snow_billing_line" as const,
            sourceId: line.id,
            sourceLabel,
            live: true,
            addedById: userId,
          };
        }));

        await innerTx.insert(invoiceEvents).values({
          companyId,
          invoiceId: invoice.id,
          revision: invoice.revision,
          actorId: userId,
          kind: "snow_sources_added",
          detail: { snowEventId: event.id, billingLineIds: groupLines.map(l => l.id) },
        });

        const stormPhoto = photoByCustomer.get(customer.id);
        if (stormPhoto) {
          const [existingLink] = await innerTx
            .select({ id: invoicePhotos.id })
            .from(invoicePhotos)
            .where(and(
              eq(invoicePhotos.companyId, companyId),
              eq(invoicePhotos.invoiceId, invoice.id),
              eq(invoicePhotos.sourceType, "snow_storm_photo"),
              eq(invoicePhotos.sourceRef, stormPhoto.id),
            ))
            .limit(1);
          if (!existingLink) {
            await innerTx
              .update(invoicePhotos)
              .set({ placement: "pages" })
              .where(and(
                eq(invoicePhotos.companyId, companyId),
                eq(invoicePhotos.invoiceId, invoice.id),
                eq(invoicePhotos.placement, "memo"),
              ));
            const [lastPhoto] = await innerTx
              .select({ order: sql<number>`coalesce(max(${invoicePhotos.sortOrder}), -1)` })
              .from(invoicePhotos)
              .where(and(eq(invoicePhotos.companyId, companyId), eq(invoicePhotos.invoiceId, invoice.id)));
            const [insertedPhoto] = await innerTx
              .insert(invoicePhotos)
              .values({
                companyId,
                invoiceId: invoice.id,
                sourceType: "snow_storm_photo",
                sourceRef: stormPhoto.id,
                placement: "memo",
                caption: stormPhoto.caption,
                sortOrder: (lastPhoto?.order ?? -1) + 1,
                takenAt: stormPhoto.takenAt,
                addedById: userId,
              })
              .returning();
            await innerTx.insert(invoiceEvents).values({
              companyId,
              invoiceId: invoice.id,
              revision: invoice.revision,
              actorId: userId,
              kind: "photo_attached",
              detail: {
                photoId: insertedPhoto.id,
                sourceType: "snow_storm_photo",
                sourceRef: stormPhoto.id,
                placement: "memo",
              },
            });
          }
        }
      }, tx);

      invoiceIds.push(invoiceId);
    }

    const parts: string[] = [];
    if (created) parts.push(`${created} created`);
    if (appended) parts.push(`${appended} updated`);
    await appendStormLog(tx, companyId, event.id, userId, `Snow invoices: ${parts.join(", ")}`);

    return { created, appended, invoiceIds };
  });
}

/** SB3: Storm send list returning every invoice that has a live line from this storm
 *  (drafts, issued, and sent), using MonthlySendListRow + status + title. */
export async function readStormSendList(
  companyId: string,
  eventId: string,
): Promise<StormSendListRow[]> {
  return db.transaction(async tx => {
    await requireStorm(tx, companyId, eventId, false);

    const billingLines = await tx
      .select({ id: snowBillingLines.id })
      .from(snowBillingLines)
      .where(and(
        eq(snowBillingLines.companyId, companyId),
        eq(snowBillingLines.snowEventId, eventId),
      ));
    if (!billingLines.length) return [];

    const liveRefs = await tx
      .select({ invoiceId: invoiceLines.invoiceId })
      .from(invoiceLines)
      .where(and(
        eq(invoiceLines.companyId, companyId),
        eq(invoiceLines.sourceType, "snow_billing_line"),
        eq(invoiceLines.live, true),
        inArray(invoiceLines.sourceId, billingLines.map(l => l.id)),
      ));
    const invoiceIds = [...new Set(liveRefs.map(r => r.invoiceId))];
    if (!invoiceIds.length) return [];

    const records = await tx
      .select({ invoice: invoices, customerName: customers.name })
      .from(invoices)
      .innerJoin(customers, and(eq(customers.id, invoices.customerId), eq(customers.companyId, companyId)))
      .where(and(
        eq(invoices.companyId, companyId),
        inArray(invoices.id, invoiceIds),
        inArray(invoices.status, ["draft", "issued"]),
      ))
      .orderBy(customers.name, invoices.invoiceSeq);
    if (!records.length) return [];

    const ids = records.map(r => r.invoice.id);
    const recipients = await loadInvoiceRecipients(tx, companyId, [...new Set(records.map(r => r.invoice.customerId))]);
    const history = await tx
      .select()
      .from(invoiceSends)
      .where(and(eq(invoiceSends.companyId, companyId), inArray(invoiceSends.invoiceId, ids)))
      .orderBy(desc(invoiceSends.createdAt), desc(invoiceSends.id));
    const events = await tx
      .select()
      .from(invoiceEvents)
      .where(and(
        eq(invoiceEvents.companyId, companyId),
        inArray(invoiceEvents.invoiceId, ids),
        eq(invoiceEvents.kind, "send_failed"),
      ))
      .orderBy(desc(invoiceEvents.createdAt), desc(invoiceEvents.id));
    const revisions = await tx
      .select({ predecessor: invoices.supersedesInvoiceId })
      .from(invoices)
      .where(and(
        eq(invoices.companyId, companyId),
        eq(invoices.status, "draft"),
        inArray(invoices.supersedesInvoiceId, ids),
      ));
    const blockedWrites = await tx
      .select()
      .from(invoiceQboPushes)
      .where(and(
        eq(invoiceQboPushes.companyId, companyId),
        inArray(invoiceQboPushes.invoiceId, ids),
        inArray(invoiceQboPushes.operation, ["void", "update"]),
      ));

    return records.map(({ invoice: i, customerName }) => {
      const attempts = history.filter(h => h.invoiceId === i.id);
      const pending = attempts.find(h => h.status === "pending" || h.status === "uncertain");
      const sent = attempts
        .filter(h => h.status === "sent" && h.sentAt)
        .sort((a, b) => b.sentAt!.getTime() - a.sentAt!.getTime())[0];

      const blocked = i.status === "draft"
        ? null
        : pending
          ? pending.status === "uncertain"
            ? "INVOICE_EMAIL_DELIVERY_UNCERTAIN"
            : "INVOICE_EMAIL_IN_PROGRESS"
          : sent || i.deliveryState === "sent"
            ? "INVOICE_ALREADY_SENT"
            : revisions.some(r => r.predecessor === i.id)
              ? "REVISION_IN_PROGRESS"
              : blockedWrites.some(p => p.invoiceId === i.id && (p.status === "pending" || p.errorCode === "QBO_OUTCOME_UNKNOWN"))
                ? "INVOICE_NOT_ISSUED"
                : !i.pdfObjectKey
                  ? "PDF_NOT_READY"
                  : i.balanceCents == null || i.taxCents == null || !i.dueDate
                    ? "INVOICE_EMAIL_MIRROR_MISSING"
                    : null;

      const failed = events.find(e => e.invoiceId === i.id);
      const code = (failed?.detail as { errorCode?: string } | null)?.errorCode;

      return {
        id: i.id,
        number: formatInvoiceNumber(i.invoicePrefix, i.invoiceSeq),
        customerId: i.customerId,
        customerName,
        amountCents: i.totalCents ?? i.preTaxTotalCents,
        contractName: i.title,
        title: i.title,
        status: i.status,
        invoicePrefix: i.invoicePrefix,
        ...recipients.get(i.customerId)!,
        deliveryState: i.deliveryState,
        lastSentAt: sent?.sentAt?.toISOString() ?? null,
        blocked,
        lastError: i.deliveryState === "failed" ? code ?? "INVOICE_EMAIL_FAILED" : null,
      };
    });
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
