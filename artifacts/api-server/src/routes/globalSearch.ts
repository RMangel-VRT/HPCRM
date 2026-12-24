import type { Express, Request, Response } from "express";
import { and, asc, desc, eq, ilike, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import {
  contacts, customers, estimates, estimateVersions, invoices, propertyManagers, tickets, ticketTypeStatuses,
} from "@workspace/db";
import { formatInvoiceNumber } from "@workspace/db/invoice-contracts";
import {
  RECENT_MAX, SEARCH_MAX, SEARCH_MIN, SEARCH_TYPES, phoneQueryDigits,
  type CustomerPreview, type SearchGroup, type SearchItem, type SearchType,
} from "../../../../lib/db/src/globalSearch";
import { representativeSeason } from "../../../../lib/db/src/contractRowTerm";
import type { UserWithContext } from "../auth";
import { db } from "../db";
import { storage } from "../storage";
import { matchesCapturedCompany } from "../lib/capturedCompany";
import { loadContractList } from "../lib/contractCenterPersistence";
import { customerContractProjector, loadCustomerContractInputs } from "../lib/customerContractSummary";
import { mayFind, searchAccess, type SearchAccess } from "../lib/globalSearchAccess";
import { contactInstant, contactPerson, readDashboardCommunications } from "../services/customerDashboardActivity";
import { estimateSearchCondition } from "../services/estimateReads";
import { isInvoiceCenterEnabled } from "../services/invoiceFeature";
import { currentInvoiceRow, invoiceSearchCondition } from "../services/invoiceReads";

/** Header search. Read-only; every query is limited to the viewer's active company. */

interface Viewer { user: UserWithContext; companyId: string; access: SearchAccess }
/** What to read: a typed query, or saved IDs (recent items). */
type Want = { q: string; limit: number } | { ids: string[] };

const likePattern = (value: string) => `%${value.replace(/[\\%_]/g, "\\$&")}%`;
const rowLimit = (want: Want) => "q" in want ? want.limit + 1 : want.ids.length;
const address = (c: { street: string | null; city: string | null; state?: string | null; zip?: string | null }) =>
  [c.street, c.city, [c.state, c.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
const activeCustomer = sql`${customers.active} IS DISTINCT FROM 'false' AND ${customers.status} IS DISTINCT FROM 'inactive'`;

// Raw, fully qualified names: a single-table projection can strip interpolated outer qualifiers.
const digitsOf = (column: SQL) => sql`regexp_replace(COALESCE(${column}, ''), '[^0-9]', '', 'g')`;
function phoneCondition(companyId: string, digits: string, billing: boolean): SQL {
  const like = `%${digits}%`;
  return or(
    sql`EXISTS (SELECT 1 FROM contacts sc, unnest(sc.phones) AS sp(phone)
      WHERE sc.company_id = ${companyId} AND sc.customer_id = customers.id AND ${digitsOf(sql`sp.phone`)} LIKE ${like})`,
    sql`EXISTS (SELECT 1 FROM property_managers spm
      WHERE spm.company_id = ${companyId} AND spm.id = customers.property_manager_id AND ${digitsOf(sql`spm.phone`)} LIKE ${like})`,
    ...(billing ? [sql`${digitsOf(sql`customers.billing_phone`)} LIKE ${like}`, sql`${digitsOf(sql`customers.billing_mobile`)} LIKE ${like}`] : []),
  )!;
}

/** For each customer found by phone, whose number it was. */
async function phoneMatches(viewer: Viewer, rows: Array<typeof customers.$inferSelect>, digits: string) {
  const found = new Map<string, string>();
  if (!rows.length) return found;
  const has = (phone: string | null | undefined) => !!phone && phone.replace(/\D/g, "").includes(digits);
  const people = await db.select({ customerId: contacts.customerId, name: contacts.name, phones: contacts.phones }).from(contacts)
    .where(and(eq(contacts.companyId, viewer.companyId), inArray(contacts.customerId, rows.map(r => r.id))))
    .orderBy(desc(contacts.isPrimary), asc(contacts.name));
  for (const person of people) {
    const phone = person.phones?.find(has);
    if (phone && !found.has(person.customerId)) found.set(person.customerId, `${person.name} · ${phone}`);
  }
  const managerIds = rows.flatMap(r => r.propertyManagerId ? [r.propertyManagerId] : []);
  const managers = managerIds.length ? await db.select({ id: propertyManagers.id, name: propertyManagers.name, phone: propertyManagers.phone })
    .from(propertyManagers).where(and(eq(propertyManagers.companyId, viewer.companyId), inArray(propertyManagers.id, managerIds))) : [];
  for (const row of rows) {
    if (found.has(row.id)) continue;
    const manager = managers.find(m => m.id === row.propertyManagerId && has(m.phone));
    if (manager) { found.set(row.id, `${manager.name} · ${manager.phone}`); continue; }
    const billing = viewer.access.office ? [row.billingPhone, row.billingMobile].find(has) : undefined;
    if (billing) found.set(row.id, `${row.billingContactName || row.billingName || row.billingCompanyName || row.name} · ${billing}`);
  }
  return found;
}

async function findCustomers(viewer: Viewer, want: Want): Promise<SearchItem[]> {
  const full = viewer.access.customers === "full";
  const digits = "q" in want && full ? phoneQueryDigits(want.q) : null;
  const match = "ids" in want ? inArray(customers.id, want.ids) : or(
    ilike(customers.name, likePattern(want.q)), ilike(customers.street, likePattern(want.q)), ilike(customers.city, likePattern(want.q)),
    digits ? phoneCondition(viewer.companyId, digits, viewer.access.office) : undefined);
  const startsWith = "q" in want ? [sql`CASE WHEN ${customers.name} ILIKE ${likePattern(want.q).slice(1)} THEN 0 ELSE 1 END`] : [];
  const rows = await db.select().from(customers)
    .where(and(eq(customers.companyId, viewer.companyId), activeCustomer, match))
    .orderBy(...startsWith, asc(customers.name), asc(customers.id)).limit(rowLimit(want));
  const phones = digits ? await phoneMatches(viewer, rows, digits) : new Map<string, string>();
  return rows.map(row => ({
    type: "customer", id: row.id, title: row.name,
    subtitle: phones.get(row.id) ?? ([row.street, row.city].filter(Boolean).join(", ") || null),
    status: row.status ?? null,
    href: full ? `/dashboard/customers/${row.id}` : `/dashboard/maps?customerId=${encodeURIComponent(row.id)}`,
    access: full ? "full" : "map",
  }));
}

const assignedOnly = (viewer: Viewer) => viewer.access.tickets === "all" ? undefined : eq(tickets.assignedToId, viewer.user.id);
const statusJoin = and(eq(ticketTypeStatuses.id, tickets.currentStatusId), eq(ticketTypeStatuses.ticketTypeId, tickets.ticketTypeId));
/** Open means the current status is not a final one. */
const openRank = sql`CASE WHEN ${ticketTypeStatuses.isFinal} = 'true' THEN 1 ELSE 0 END`;

async function findTickets(viewer: Viewer, want: Want): Promise<SearchItem[]> {
  const match = "ids" in want ? inArray(tickets.id, want.ids) : or(
    ilike(tickets.title, likePattern(want.q)), ilike(customers.name, likePattern(want.q)),
    ilike(tickets.invoiceNumber, likePattern(want.q)), ilike(tickets.estimateNumber, likePattern(want.q)));
  const rows = await db.select({ id: tickets.id, title: tickets.title, customerName: customers.name, status: ticketTypeStatuses.name })
    .from(tickets)
    .leftJoin(customers, and(eq(customers.id, tickets.customerId), eq(customers.companyId, viewer.companyId)))
    .leftJoin(ticketTypeStatuses, statusJoin)
    .where(and(eq(tickets.companyId, viewer.companyId), assignedOnly(viewer), match))
    .orderBy(openRank, desc(tickets.updatedAt), desc(tickets.id)).limit(rowLimit(want));
  return rows.map(row => ({ type: "ticket", id: row.id, title: row.title, subtitle: row.customerName, status: row.status,
    href: `/dashboard/tickets/${row.id}` }));
}

async function findContracts(viewer: Viewer, want: Want): Promise<SearchItem[]> {
  // The Contract Center's own list: same customer-name filter and displayed status.
  const list = await loadContractList(db, viewer.companyId, "q" in want ? { q: want.q } : {});
  const rows = list.filter(item => "q" in want || want.ids.includes(item.id))
    .map(item => ({ item, term: representativeSeason(item) }))
    // The list's default order: season end date, then customer.
    .sort((a, b) => (a.term?.endDate ?? "").localeCompare(b.term?.endDate ?? "") || a.item.customerName.localeCompare(b.item.customerName));
  return rows.slice(0, rowLimit(want)).map(({ item, term }) => ({
    type: "contract", id: item.id, title: item.customerName, subtitle: term?.seasonLabel ?? null,
    status: term?.displayStatus ?? null, line: term?.line ?? item.line, href: `/dashboard/contracts/${item.id}`,
  }));
}

async function findEstimates(viewer: Viewer, want: Want): Promise<SearchItem[]> {
  const match = "ids" in want ? inArray(estimates.id, want.ids) : or(
    estimateSearchCondition(likePattern(want.q)),
    // "E-1001 · Title" is how a row reads, so typing it that way finds it.
    ilike(sql`${estimates.estimateNumber} || ' · ' || ${estimates.title}`, likePattern(want.q)));
  const rows = await db.select({ id: estimates.id, number: estimates.estimateNumber, title: estimates.title,
    customerName: customers.name, status: estimateVersions.status })
    .from(estimates)
    .innerJoin(customers, and(eq(customers.id, estimates.customerId), eq(customers.companyId, viewer.companyId)))
    .leftJoin(estimateVersions, and(eq(estimateVersions.id, estimates.currentVersionId),
      eq(estimateVersions.companyId, viewer.companyId), eq(estimateVersions.estimateId, estimates.id)))
    .where(and(eq(estimates.companyId, viewer.companyId), isNull(estimates.voidedAt), match))
    .orderBy(desc(estimates.updatedAt), desc(estimates.id)).limit(rowLimit(want));
  return rows.map(row => ({ type: "estimate", id: row.id, title: `${row.number} · ${row.title}`, subtitle: row.customerName,
    status: row.status, href: `/dashboard/estimates/builder/${row.id}` }));
}

async function findInvoices(viewer: Viewer, want: Want): Promise<SearchItem[]> {
  const match = "ids" in want ? inArray(invoices.id, want.ids) : invoiceSearchCondition(want.q);
  const rows = await db.select({ id: invoices.id, prefix: invoices.invoicePrefix, seq: invoices.invoiceSeq,
    title: invoices.title, customerName: customers.name, status: invoices.status })
    .from(invoices)
    .innerJoin(customers, and(eq(customers.id, invoices.customerId), eq(customers.companyId, viewer.companyId)))
    .where(and(eq(invoices.companyId, viewer.companyId), currentInvoiceRow(), ne(invoices.status, "cancelled"), match))
    .orderBy(desc(invoices.updatedAt), asc(invoices.id)).limit(rowLimit(want));
  return rows.map(row => ({ type: "invoice", id: row.id, title: `${formatInvoiceNumber(row.prefix, row.seq)} · ${row.title}`,
    subtitle: row.customerName, status: row.status, href: `/dashboard/invoicing/invoices/${row.id}` }));
}

const FINDERS: Record<SearchType, (viewer: Viewer, want: Want) => Promise<SearchItem[]>> = {
  customer: findCustomers, ticket: findTickets, contract: findContracts, estimate: findEstimates, invoice: findInvoices,
};

async function preview(viewer: Viewer, customerId: string): Promise<CustomerPreview | null> {
  const { companyId, user, access } = viewer;
  const [customer] = await db.select().from(customers).where(and(eq(customers.companyId, companyId), eq(customers.id, customerId)));
  if (!customer) return null;
  const base = { id: customer.id, name: customer.name, address: address(customer) };
  if (access.customers !== "full") return { ...base, access: "map" };

  const people = await db.select().from(contacts)
    .where(and(eq(contacts.companyId, companyId), eq(contacts.customerId, customer.id))).orderBy(asc(contacts.name), asc(contacts.id));
  const person = people.find(p => p.isPrimary === "true") ?? people.find(p => p.phones?.some(Boolean));
  let contact: CustomerPreview["contact"] = person
    ? { name: person.name, phone: person.phones?.find(Boolean) ?? null, manager: false } : null;
  if (!contact && customer.propertyManagerId) {
    const [manager] = await db.select({ name: propertyManagers.name, phone: propertyManagers.phone }).from(propertyManagers)
      .where(and(eq(propertyManagers.companyId, companyId), eq(propertyManagers.id, customer.propertyManagerId)));
    if (manager) contact = { name: manager.name, phone: manager.phone || null, manager: true };
  }

  const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(tickets)
    .leftJoin(ticketTypeStatuses, statusJoin)
    .where(and(eq(tickets.companyId, companyId), eq(tickets.customerId, customer.id), assignedOnly(viewer),
      sql`${ticketTypeStatuses.isFinal} IS DISTINCT FROM 'true'`));

  const result: CustomerPreview = {
    ...base, access: "full", status: customer.status, isParent: customer.isParent === "true",
    contact, gateCode: customer.gateCode?.trim() || null, openTickets: count,
  };
  const unavailable: NonNullable<CustomerPreview["unavailable"]> = [];
  try {
    // Non-commercial inputs only: no price is read.
    const summary = customerContractProjector(await loadCustomerContractInputs(db, companyId, false))(customer.id);
    result.contract = (summary?.current ?? []).map(term => ({ label: term.label, line: term.line, state: term.state }));
  } catch (error) {
    console.error("Search preview: contract read failed", error);
    unavailable.push("contract");
  }
  if (access.office) {
    try {
      const rows = await readDashboardCommunications(storage, user, customer.id);
      const last = rows.sort((a, b) => contactInstant(b).getTime() - contactInstant(a).getTime())[0];
      result.lastContact = last ? { at: contactInstant(last).toISOString(), person: contactPerson(last) || null } : null;
    } catch (error) {
      console.error("Search preview: last contact read failed", error);
      unavailable.push("lastContact");
    }
  }
  if (unavailable.length) result.unavailable = unavailable;
  return result;
}

async function viewerFor(req: Request, res: Response): Promise<Viewer | null> {
  if (!req.isAuthenticated?.()) { res.status(401).json({ message: "Not authenticated" }); return null; }
  const user = req.user as UserWithContext;
  if (!user.activeCompanyId) { res.status(403).json({ message: "No active company" }); return null; }
  if (!matchesCapturedCompany(req, res, user.activeCompanyId)) return null;
  res.set("Cache-Control", "private, no-store");
  return { user, companyId: user.activeCompanyId, access: searchAccess(user, await isInvoiceCenterEnabled(user.activeCompanyId)) };
}

export function registerGlobalSearchRoutes(app: Express) {
  app.get("/api/search", async (req, res, next): Promise<void> => {
    try {
      const viewer = await viewerFor(req, res);
      if (!viewer) return;
      const { q: raw = "", type } = req.query;
      if (typeof raw !== "string" || raw.trim().length > SEARCH_MAX) { res.status(400).json({ message: "Invalid search" }); return; }
      if (type !== undefined && !SEARCH_TYPES.includes(type as SearchType)) { res.status(400).json({ message: "Invalid type" }); return; }
      const q = raw.trim();
      const groups: SearchGroup[] = [];
      if (q.length >= SEARCH_MIN) {
        const limit = type ? 20 : 5;
        // A type the viewer can't have is never queried, so nothing about it can leak.
        for (const kind of (type ? [type as SearchType] : SEARCH_TYPES).filter(k => mayFind(viewer.access, k))) {
          const items = await FINDERS[kind](viewer, { q, limit });
          if (items.length) groups.push({ type: kind, hasMore: items.length > limit, items: items.slice(0, limit) });
        }
      }
      res.json({ groups });
    } catch (error) { next(error); }
  });

  app.get("/api/search/recent", async (req, res, next): Promise<void> => {
    try {
      const viewer = await viewerFor(req, res);
      if (!viewer) return;
      const raw = req.query.items ?? "";
      if (typeof raw !== "string" || raw.length > 1000) { res.status(400).json({ message: "Invalid items" }); return; }
      const refs = raw.split(",").slice(0, RECENT_MAX).flatMap(part => {
        const [type, id] = part.split(":");
        return id && SEARCH_TYPES.includes(type as SearchType) && mayFind(viewer.access, type as SearchType)
          ? [{ type: type as SearchType, id }] : [];
      });
      const found = new Map<string, SearchItem>();
      for (const kind of SEARCH_TYPES) {
        const ids = refs.filter(r => r.type === kind).map(r => r.id);
        if (!ids.length) continue;
        for (const item of await FINDERS[kind](viewer, { ids })) found.set(`${kind}:${item.id}`, item);
      }
      res.json({ items: refs.flatMap(r => found.get(`${r.type}:${r.id}`) ?? []) });
    } catch (error) { next(error); }
  });

  app.get("/api/search/customers/:id", async (req, res, next): Promise<void> => {
    try {
      const viewer = await viewerFor(req, res);
      if (!viewer) return;
      const result = viewer.access.customers ? await preview(viewer, String(req.params.id)) : null;
      if (!result) { res.status(404).json({ message: "Customer not found" }); return; }
      res.json(result);
    } catch (error) { next(error); }
  });
}
