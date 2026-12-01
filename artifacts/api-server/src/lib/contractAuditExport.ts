import archiver from "archiver";
import { PassThrough, type Readable } from "node:stream";
import type { Response } from "express";
import type { AuditData } from "./contractAuditData";
import { MONTHS, IMPORT_HEADERS, rateCsvText } from "./contractAuditFiles";
import { ObjectStorageService } from "../objectStorage";
import { companyToday } from "./companyDay";
import { displayStatus, recoverPayments } from "./contractCenterService";

export function csv(headers: string[], rows: unknown[][]): string {
  const quote = (v: unknown) => {
    let text = v === null || v === undefined ? "" : String(v);
    // RFC quoting does not stop Excel from evaluating cell formulas. Prefix
    // untrusted formula-leading text before quoting, including whitespace/control
    // prefixes. Plain decimal numbers remain usable as money in the audit.
    if (typeof v !== "number" && !/^-?\d+(?:\.\d+)?$/.test(text) &&
        (/^[\s\u0000-\u001f]*[=+\-@]/.test(text) || /^[\t\r]/.test(text)))
      text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [headers, ...rows].map(row => row.map(quote).join(",")).join("\r\n") + "\r\n";
}
export const dollars = (value: number | null | undefined) => value == null ? "" : `${value < 0 ? "-" : ""}${Math.floor(Math.abs(value) / 100)}.${String(Math.abs(value) % 100).padStart(2, "0")}`;
const iso = (date: Date | null | undefined) => date?.toISOString() ?? "";
export const legacyDay = (date: Date | null | undefined) => iso(date).slice(0, 10);
export function safeArchiveName(name: string) {
  return name.replace(/[\/\\:*?"<>|\x00-\x1f]/g, "-").trim().slice(0, 120).replace(/^\.+$/, "-") || "unnamed";
}
export function auditBatches(data: AuditData, size: number) {
  const ids = new Set(data.contracts.map(c => c.customerId));
  const sorted = data.customers.filter(c => ids.has(c.id)).sort((a, b) =>
    a.name.toLowerCase().localeCompare(b.name.toLowerCase(), "en") || a.id.localeCompare(b.id, "en"));
  return Array.from({ length: Math.ceil(sorted.length / size) }, (_, i) => {
    const group = sorted.slice(i * size, (i + 1) * size);
    const customers = new Set(group.map(c => c.id));
    const contracts = new Set(data.contracts.filter(c => customers.has(c.customerId)).map(c => c.id));
    const docs = data.documents.filter(d => contracts.has(d.contractId));
    return { batch: i + 1, firstName: group[0].name, lastName: group.at(-1)!.name,
      customers: group.length, documents: docs.length, bytes: docs.reduce((n, d) => n + d.fileSize, 0), customerIds: [...customers] };
  });
}
const RATE_COLUMNS = ["generalLabor", "operatorLabor", "irrigationLabor", "emergencyGeneralLabor", "emergencyIrrigationLabor",
  "handShovelLabor", "plowTruck", "atv", "skidSteer", "snowBlower", "iceMeltMaterial", "iceMeltApplicationLabor"] as const;
const snake = (key: string) => key.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`);
export const SEASON_COLUMNS = "customer_id customer_name parent_customer_name agreement_id import_ref line form term_id season start end status display_status renewed_from_term_id signed_at annual_price payment_lines documents snow_triggers snow_walks_inches snow_drives_inches".split(" ");
function sortedSeasons(data: AuditData, customerIds: string[]) {
  const ids = new Set(customerIds);
  return data.terms.flatMap(t => {
    const a = data.agreements.find(a => a.id === t.agreementId);
    const c = a && data.customers.find(c => c.id === a.customerId);
    return a && c && ids.has(c.id) ? [{ t, a, c }] : [];
  }).sort((a, b) => a.c.name.toLowerCase().localeCompare(b.c.name.toLowerCase(), "en") ||
    a.t.startDate.localeCompare(b.t.startDate) || a.t.id.localeCompare(b.t.id));
}
function paymentExportRows(data: AuditData, term: AuditData["terms"][number]) {
  const rows = (data.billing ?? []).filter(r => r.termId === term.id);
  if (term.paymentSchedule === "explicit")
    return rows.map(r => [term.id, r.component, ...MONTHS.map(() => ""), r.isFee ? "yes" : "", r.month.slice(0, 7), dollars(r.amountCents)]);
  return (term.paymentPattern ?? recoverPayments(rows)).map(p => [term.id, p.component,
    ...MONTHS.map((_, i) => dollars(p.months.find(m => m.month === i + 1)?.amountCents ?? 0)), p.fee ? "yes" : "", "", ""]);
}
export function seasonCsv(data: AuditData, customerIds: string[]) {
  const today = companyToday();
  return csv(SEASON_COLUMNS, sortedSeasons(data, customerIds).map(({ t, a, c }) => [
    c.id, c.name, data.customers.find(p => p.id === c.parentCustomerId)?.name, a.id, a.importRef, t.line, t.form,
    t.id, t.seasonLabel, t.startDate, t.endDate, t.status, displayStatus(t, data.terms, today), t.renewedFromTermId,
    iso(t.signedAt), dollars(t.annualPriceCents),
    (t.paymentSchedule === "explicit" ? (data.billing ?? []).filter(b => b.termId === t.id).map(r =>
      `${r.component}${r.isFee ? " [Fee]" : ""}: ${r.month.slice(0, 7)} ${dollars(r.amountCents)}`) :
    (t.paymentPattern ?? recoverPayments((data.billing ?? []).filter(b => b.termId === t.id))).map(p => {
      const amounts = new Set(p.months.map(m => m.amountCents));
      return `${p.component}${p.fee ? " [Fee]" : ""}: ${amounts.size === 1 ? `${p.months.length} x ${dollars(p.months[0].amountCents)} (${p.months.map(m => MONTHS[m.month - 1]).join(", ")})`
        : p.months.map(m => `${MONTHS[m.month - 1]} ${dollars(m.amountCents)}`).join(", ")}`;
     })).join("; "), data.termDocs.filter(d => d.termId === t.id).length,
     t.snowTriggers, t.snowWalksInches, t.snowDrivesInches,
  ]));
}
export function currentCsvTables(data: AuditData) {
  const ids = data.customers.map(c => c.id), seasons = sortedSeasons(data, ids);
  const stated = (id: string) => (data.rates ?? []).filter(r => r.termId === id)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.rateKey.localeCompare(b.rateKey));
  const contractRows = seasons.map(({ t, a, c }) => ({
    contract_ref: t.id, agreement_ref: a.importRef ?? a.id, customer_id: c.id, customer_name: c.name,
    line: t.line, form: t.form, season_label: t.seasonLabel, start_date: t.startDate, end_date: t.endDate,
    status: t.status, signed_date: legacyDay(t.signedAt), renews_ref: t.renewedFromTermId,
    snow_pricing: t.snowPricing, snow_flat_price: dollars(t.snowFlatPriceCents),
    legal_name: t.legalName, managing_agent_name: t.managingAgentName, project_contact: t.projectContact,
    contact_phone: t.contactPhone, contact_email: t.contactEmail, project_address: t.projectAddress,
    po: t.po, snow_triggers: t.snowTriggers, notes: t.notes,
    snow_walks_inches: t.snowWalksInches, snow_drives_inches: t.snowDrivesInches,
    allow_pre_start: t.paymentSchedule === "explicit" && (data.billing ?? []).some(r => r.termId === t.id && r.month < t.startDate.slice(0, 7) + "-01") ? "yes" : "",
  }));
  return {
    "contracts.csv": csv(IMPORT_HEADERS["contracts.csv"], contractRows.map(row =>
      IMPORT_HEADERS["contracts.csv"].map(k => row[k as keyof typeof row]))),
    "rates.csv": csv(IMPORT_HEADERS["rates.csv"], seasons.flatMap(({ t }) => stated(t.id).map(r => [
      t.id, r.rateKey, r.priceCents === null ? "\\N" : dollars(r.priceCents), rateCsvText(r.priceText),
      rateCsvText(r.minimum), rateCsvText(r.unit), rateCsvText(r.label), rateCsvText(r.category), r.line,
    ]))),
    "payments.csv": csv(IMPORT_HEADERS["payments.csv"], seasons.flatMap(({ t }) => paymentExportRows(data, t))),
    "scope.csv": csv(IMPORT_HEADERS["scope.csv"], seasons.flatMap(({ t }) =>
      (data.scope ?? []).filter(s => s.termId === t.id).map(s => [
        t.id, s.serviceKey, s.included, s.quantity, s.unit, ...(s.monthSpread ?? Array(12).fill("")),
        (s.details as { label?: string } | null)?.label, s.notes,
      ]))),
    "documents.csv": csv(IMPORT_HEADERS["documents.csv"], []),
    "contract_center.csv": seasonCsv(data, ids),
    "term_payments.csv": csv(["term_id", ...IMPORT_HEADERS["payments.csv"].slice(1)], seasons.flatMap(({ t }) => paymentExportRows(data, t))),
    "term_rates.csv": csv("term_id rate_key label price price_text unit minimum card_price category line sort_order card_price_text".split(" "),
      seasons.flatMap(({ t }) => stated(t.id)
        .map(r => [t.id, r.rateKey, r.label, dollars(r.priceCents), r.priceText, r.unit, r.minimum, dollars(r.cardPriceCents),
          r.category, r.line, r.sortOrder, r.cardPriceText]))),
    "rate_card.csv": rateCardCsv(data),
  };
}
function rateCardCsv(data: AuditData) {
  return csv("rate_key line category label price price_text unit minimum active".split(" "),
    data.card.map(r => [r.rateKey, r.line, r.category, r.label, dollars(r.priceCents), r.priceText, r.unit, r.minimum, r.active]));
}
export async function streamCurrentExport(res: Response, data: AuditData) {
  const archive = archiver("zip", { zlib: { level: 6 } });
  const close = () => { if (!res.writableFinished) archive.abort(); };
  const finished = new Promise<void>(resolve => {
    res.once("finish", resolve); res.once("close", resolve); res.once("error", resolve);
  });
  res.once("close", close);
  archive.on("error", () => { archive.abort(); res.destroy(); });
  archive.on("warning", () => { archive.abort(); res.destroy(); });
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="current-contracts-${companyToday()}.zip"`);
  archive.pipe(res);
  try {
    for (const [name, text] of Object.entries(currentCsvTables(data))) archive.append(text, { name });
    await archive.finalize(); await finished;
  } catch { archive.abort(); res.destroy(); }
  finally { res.off("close", close); }
}
export function auditCsvTables(data: AuditData, customerIds: string[]) {
  const ids = new Set(customerIds), customers = data.customers.filter(c => ids.has(c.id));
  const old = data.contracts.filter(c => ids.has(c.customerId)), contractIds = new Set(old.map(c => c.id));
  const documents = data.documents.filter(d => contractIds.has(d.contractId));
  const documentPath = (d: typeof documents[number]) => {
    const customerId = old.find(c => c.id === d.contractId)!.customerId;
    const name = customers.find(c => c.id === customerId)!.name;
    return `documents/${safeArchiveName(name)}/${safeArchiveName(d.id)}__${safeArchiveName(d.filename)}`;
  };
  const tables: Record<string, string> = {
    "customers.csv": csv(["customer_id", "name", "parent_customer_id", "is_parent", "management_company", "address", "city", "state", "zip", "primary_contact_name", "primary_contact_phone", "primary_contact_email"],
      customers.map(c => { const contact = data.contacts.find(p => p.customerId === c.id && p.isPrimary === "true");
        return [c.id, c.name, c.parentCustomerId, c.isParent, c.managementCompany, c.street, c.city, c.state, c.zip, contact?.name, contact?.phones?.join(";"), contact?.emails?.join(";")]; })),
    "old_contracts.csv": csv("contract_id customer_id customer_name service_type billing_pattern start_date end_date start_raw end_raw status po notes mobilization_fee updated_at".split(" "),
      old.map(c => [c.id, c.customerId, customers.find(r => r.id === c.customerId)?.name, c.serviceType, c.billingPattern,
        legacyDay(c.startDate), legacyDay(c.endDate), iso(c.startDate), iso(c.endDate), c.status, c.po, c.notes, dollars(c.mobilizationFeeAmount), iso(c.updatedAt)])),
    "old_monthly_amounts.csv": csv(["contract_id", "month", "amount"],
      data.amounts.filter(r => contractIds.has(r.contractId)).map(r => [r.contractId, r.month, dollars(r.amount)])),
    "old_services.csv": csv(["contract_id", "service_type", "annual_count", ...MONTHS, "service_parameters"],
      data.services.filter(r => contractIds.has(r.contractId)).map(r => [r.contractId, r.serviceType, r.annualCount,
        ...MONTHS.map((_, i) => r.monthlyDistribution[i] ?? 0), JSON.stringify(r.serviceParameters)])),
    "old_rate_sheets.csv": csv(["customer_id", ...RATE_COLUMNS.map(snake)],
      data.sheets.filter(r => ids.has(r.customerId)).map(r => [r.customerId, ...RATE_COLUMNS.map(k => dollars(r[k]))])),
    "old_documents.csv": csv("document_id contract_id customer_id version filename mime_type file_size uploaded_at zip_path".split(" "),
      documents.map(d => [d.id, d.contractId, old.find(c => c.id === d.contractId)!.customerId, d.version, d.filename, d.mimeType, d.fileSize, iso(d.uploadedAt), documentPath(d)])),
    "contract_center.csv": seasonCsv(data, customerIds),
    "payments.csv": csv(IMPORT_HEADERS["payments.csv"], sortedSeasons(data, customerIds).flatMap(({ t }) => paymentExportRows(data, t))),
    "rate_card.csv": rateCardCsv(data),
  };
  return { tables, documents: documents.map(d => ({ document: d, path: documentPath(d) })) };
}

export async function streamAuditExport(res: Response, data: AuditData, batch: number, size: number, documents: boolean,
  appVersion: string, openObject?: (path: string) => Promise<Readable>) {
  const batches = auditBatches(data, size), selected = batches[batch - 1];
  if (!selected) { res.status(400).json({ message: "Batch is outside the available range" }); return; }
  const archive = archiver("zip", { zlib: { level: 6 } });
  const sources = new Set<Readable>();
  let disconnected = false;
  const cleanup = () => { disconnected = true; archive.abort(); for (const stream of sources) stream.destroy(); };
  const close = () => { if (!res.writableFinished) cleanup(); };
  res.once("close", close);
  res.once("error", cleanup);
  const finished = new Promise<void>(resolve => {
    res.once("finish", resolve); res.once("close", resolve); res.once("error", resolve);
  });
  archive.once("error", () => { cleanup(); res.destroy(); });
  archive.on("warning", () => { cleanup(); res.destroy(); });
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="contract-audit-batch-${batch}-of-${batches.length}-${companyToday()}.zip"`);
  archive.pipe(res);
  const exportedAt = new Date().toISOString();
  archive.append(JSON.stringify({ exportedAt, batch, batches: batches.length, size, customerIds: selected.customerIds, appVersion }, null, 2), { name: "manifest.json" });
  const contents = auditCsvTables(data, selected.customerIds);
  for (const [name, text] of Object.entries(contents.tables)) archive.append(text, { name });
  const storage = documents && !openObject ? new ObjectStorageService() : null;
  try {
    if (documents) for (const { document, path } of contents.documents) {
      if (disconnected) break;
      // Stage one document stream into the archive. A failed stream becomes a
      // truncated entry plus a diagnostic, never an archive-level stream error.
      let source: Readable | undefined, pass: PassThrough | undefined;
      try {
        source = openObject ? await openObject(document.storageObjectPath)
          : (await storage!.getObjectEntityFile(document.storageObjectPath)).createReadStream();
        if (disconnected) { source.destroy(); break; }
        pass = new PassThrough(); sources.add(source); sources.add(pass);
        archive.append(pass, { name: path });
        // Do not use pipeline here: it destroys the archive input on source failure.
        await new Promise<void>((resolve, reject) => {
          source!.once("error", () => { pass!.end(); reject(new Error("Unreadable object")); });
          source!.once("end", resolve);
          source!.once("close", () => { if (!source!.readableEnded) { pass!.end(); reject(new Error("Object stream closed")); } });
          source!.pipe(pass!);
        });
      } catch {
        if (!disconnected) archive.append(`Document ${document.id} could not be read from storage. Re-check the source document; no stored file was changed.\n`,
          { name: path.slice(0, path.lastIndexOf("/") + 1) + `${safeArchiveName(document.id)}__MISSING.txt` });
      } finally { if (source) { sources.delete(source); source.destroy(); } if (pass) sources.delete(pass); }
    }
    if (!disconnected) await archive.finalize();
    await finished;
  } catch { cleanup(); res.destroy(); }
  finally { res.off("close", close); res.off("error", cleanup); }
}
