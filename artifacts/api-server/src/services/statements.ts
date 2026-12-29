import { and, asc, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { customers, invoices, invoiceLines, qboConnections, statements, statementItems, type Statement } from "@workspace/db";
import { buildStatementInput, statementSelectionInput, type StatementDetail, type StatementInvoice } from "@workspace/db/statement-contracts";
import { formatInvoiceNumber } from "@workspace/db/invoice-contracts";
import { db, type AppTransaction } from "../db";
import { InvoiceError, requireInvoice } from "./invoiceErrors";
import { monthBounds, readExternalInvoices } from "./statementSources";
import { statementBranches, branchCode, sumCents, type BranchInput } from "./statementBranches";
import { propertyAddress } from "./invoiceReads";
import { billsThroughParent } from "./customerBilling";

export const statementScope = (companyId: string, id: string) => and(eq(statements.companyId, companyId), eq(statements.id, id));
export async function lockStatement(tx: AppTransaction, companyId: string, id: string) {
  return requireInvoice((await tx.select().from(statements).where(statementScope(companyId, id)).for("update"))[0]);
}
export function editableStatement(statement: Statement) {
  if (statement.status !== "draft" || statement.communicationId) throw new InvoiceError(409, "STATEMENT_LOCKED");
}
export async function statementCustomer(tx: Pick<AppTransaction, "select">, companyId: string, customerId: string) {
  return requireInvoice((await tx.select().from(customers).where(and(eq(customers.companyId, companyId), eq(customers.id, customerId))))[0]);
}
export async function buildStatement(companyId: string, body: unknown) {
  const input = buildStatementInput.parse(body);
  const id = await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`statement:${companyId}:${input.customerId}:${input.month}`},0))`);
    const customer = await statementCustomer(tx, companyId, input.customerId);
    if (!customer.sendMonthlyStatement) throw new InvoiceError(409, "STATEMENT_CUSTOMER_NOT_ENABLED");
    let statement = (await tx.select().from(statements).where(and(eq(statements.companyId, companyId),
      eq(statements.customerId, input.customerId), eq(statements.periodMonth, input.month))).for("update"))[0];
    if (!statement) {
      if (!customer.qboCustomerId) throw new InvoiceError(409, "STATEMENT_CUSTOMER_NOT_LINKED");
      const [connection] = await tx.select().from(qboConnections).where(eq(qboConnections.companyId, companyId));
      if (!connection || connection.status !== "connected") throw new InvoiceError(409, "STATEMENT_QBO_UNAVAILABLE");
      [statement] = await tx.insert(statements).values({ companyId, customerId: customer.id,
        periodMonth: input.month, number: `ST-${input.month.slice(0, 7)}`, qboRealmId: connection.realmId,
        qboEnvironment: connection.environment, qboCustomerId: customer.qboCustomerId }).returning();
    }
    // Idempotent reopening never modifies an issued document or its selections.
    if (statement.status === "draft" && !statement.communicationId) await appendStatementMonth(tx, statement);
    return statement.id;
  });
  return readStatement(companyId, id);
}
/** The statement customer plus its direct branches whose invoices bill through it. */
async function statementAccounts(tx: AppTransaction, companyId: string, customer: typeof customers.$inferSelect) {
  const children = await tx.select().from(customers)
    .where(and(eq(customers.companyId, companyId), eq(customers.parentCustomerId, customer.id)));
  const accounts = [customer, ...children.filter(child => billsThroughParent(child, customer))];
  return { children, ids: accounts.map(a => a.id), names: new Map(accounts.map(a => [a.id, a.name])) };
}
async function appendStatementMonth(tx: AppTransaction, statement: Statement) {
  const { companyId, customerId, periodMonth, id } = statement;
  const customer = await statementCustomer(tx, companyId, customerId);
  if (customer.qboCustomerId !== statement.qboCustomerId) throw new InvoiceError(409, "STATEMENT_QBO_BINDING_CHANGED");
  const remote = await readExternalInvoices(companyId, customer.qboCustomerId, periodMonth, tx, undefined,
    { realmId: statement.qboRealmId, environment: statement.qboEnvironment });
  const bounds = monthBounds(periodMonth);
  const accounts = await statementAccounts(tx, companyId, customer);
  const crm = await tx.select().from(invoices).where(and(eq(invoices.companyId, companyId), inArray(invoices.customerId, accounts.ids),
    eq(invoices.status, "issued"), gte(invoices.txnDate, bounds.start), lt(invoices.txnDate, bounds.end)))
    .orderBy(asc(invoices.txnDate), asc(invoices.invoicePrefix), asc(invoices.invoiceSeq), asc(invoices.id));
  const old = await tx.select().from(statementItems).where(and(eq(statementItems.companyId, companyId), eq(statementItems.statementId, id)));
  let order = Math.max(-1, ...old.map(i => i.sortOrder)) + 1;
  for (const invoice of crm) {
    if (old.some(i => i.invoiceId === invoice.id)) continue;
    await tx.insert(statementItems).values({ companyId, statementId: id, invoiceId: invoice.id,
      included: invoice.invoicePrefix !== "PR", sortOrder: order++ }).onConflictDoNothing();
  }
  for (const invoice of remote.invoices.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))) {
    if (old.some(i => i.qboInvoiceId === invoice.id)) continue;
    await tx.insert(statementItems).values({ companyId, statementId: id, qboInvoiceId: invoice.id,
      qboDocNumber: invoice.number, included: true, sortOrder: order++ }).onConflictDoNothing();
  }
  await tx.update(statements).set({ updatedAt: new Date() }).where(statementScope(companyId, id));
}
export async function refreshStatement(companyId: string, id: string) {
  await db.transaction(async tx => {
    const statement = await lockStatement(tx, companyId, id); editableStatement(statement);
    await appendStatementMonth(tx, statement);
  });
  return readStatement(companyId, id);
}
export async function selectStatementInvoice(companyId: string, id: string, itemId: string, body: unknown) {
  const input = statementSelectionInput.parse(body);
  await db.transaction(async tx => {
    editableStatement(await lockStatement(tx, companyId, id));
    requireInvoice((await tx.update(statementItems).set(input).where(and(eq(statementItems.companyId, companyId),
      eq(statementItems.statementId, id), eq(statementItems.id, itemId))).returning())[0]);
    await tx.update(statements).set({ updatedAt: new Date() }).where(statementScope(companyId, id));
  });
  return readStatement(companyId, id);
}
/** Both screens and PDFs read this same projection. Nothing writes copied amounts.
 * Missing sources stay visible, selected and unknown until the user changes selection. */
export async function statementContext(tx: AppTransaction, companyId: string, statement: Statement) {
  const customer = await statementCustomer(tx, companyId, statement.customerId);
  if (customer.qboCustomerId !== statement.qboCustomerId) throw new InvoiceError(409, "STATEMENT_QBO_BINDING_CHANGED");
  const remote = await readExternalInvoices(companyId, customer.qboCustomerId, statement.periodMonth, tx, undefined,
    { realmId: statement.qboRealmId, environment: statement.qboEnvironment });
  const items = await tx.select().from(statementItems).where(and(eq(statementItems.companyId, companyId),
    eq(statementItems.statementId, statement.id))).orderBy(asc(statementItems.sortOrder), asc(statementItems.id));
  const ids = items.flatMap(i => i.invoiceId ? [i.invoiceId] : []);
  const accounts = await statementAccounts(tx, companyId, customer);
  const crm = ids.length ? await tx.select().from(invoices).where(and(eq(invoices.companyId, companyId),
    inArray(invoices.customerId, accounts.ids), inArray(invoices.id, ids))) : [];
  const lines = ids.length ? await tx.select().from(invoiceLines).where(and(eq(invoiceLines.companyId, companyId),
    inArray(invoiceLines.invoiceId, ids))).orderBy(asc(invoiceLines.displayOrder), asc(invoiceLines.id)) : [];
  const branchNames = new Map<string, string>();
  for (const child of accounts.children) {
    const code = branchCode(`${child.customerNumber ?? ""} ${child.name}`);
    if (code) branchNames.set(code, child.name);
  }
  for (const invoice of remote.invoices) {
    const code = branchCode(invoice.customerName);
    if (code && !branchNames.has(code)) branchNames.set(code, invoice.customerName);
  }
  const branchInputs: BranchInput[] = [];
  const rows: StatementInvoice[] = items.map(item => {
    const invoice = crm.find(i => i.id === item.invoiceId), external = remote.invoices.find(i => i.id === item.qboInvoiceId);
    const valid = invoice?.status === "issued", missing = item.invoiceId ? !valid : !external;
    const amountCents = valid ? invoice.totalCents : external?.amountCents ?? null;
    const balanceCents = valid ? invoice.balanceCents : external?.balanceCents ?? null;
    const number = invoice ? formatInvoiceNumber(invoice.invoicePrefix, invoice.invoiceSeq) : external?.number ?? item.qboDocNumber ?? "—";
    if (item.included && !missing && amountCents !== null) {
      const work = invoice?.workLocationSnapshot as { name?: string; address?: string } | null;
      branchInputs.push({ prefix: invoice?.invoicePrefix ?? "external", totalCents: amountCents,
        workLocation: work ? `${work.name ?? ""} ${work.address ?? ""}` : "",
        branchCustomerName: (invoice ? accounts.names.get(invoice.customerId) : external?.customerName) ?? "",
        lines: invoice ? lines.filter(l => l.invoiceId === invoice.id).map(l => ({ description: l.description, amountCents: l.amountCents ?? 0 }))
          : external!.lines });
    }
    return { id: item.id, invoiceId: item.invoiceId, qboInvoiceId: item.qboInvoiceId, number, included: item.included,
      sortOrder: item.sortOrder, source: item.invoiceId ? "crm" : "quickbooks", prefix: invoice?.invoicePrefix ?? null,
      date: invoice?.txnDate ?? external?.date ?? null, description: invoice?.title ?? external?.lines.map(l => l.description).filter(Boolean).join("; ") ?? "",
      amountCents, balanceCents, missing, pdfReady: item.invoiceId ? !!invoice?.pdfObjectKey && valid : !!external };
  });
  const selected = rows.filter(i => i.included), known = selected.length > 0 && selected.every(i => !i.missing && i.balanceCents !== null && i.amountCents !== null);
  const paid = known && selected.every(i => i.balanceCents === 0 && i.amountCents! > 0);
  const po = [...new Set(crm.filter(i => rows.some(r => r.invoiceId === i.id && r.included)).map(i => i.poNumber).filter(Boolean))].join(", ") || null;
  const bounds = monthBounds(statement.periodMonth);
  const contractInvoices = await tx.select({ status: invoices.status, qboId: invoices.qboInvoiceId }).from(invoices).where(and(
    eq(invoices.companyId, companyId), inArray(invoices.customerId, accounts.ids), inArray(invoices.invoicePrefix, ["MA", "SN"]),
    inArray(invoices.status, ["draft", "issued"]), gte(invoices.txnDate, bounds.start), lt(invoices.txnDate, bounds.end)));
  const detail: StatementDetail = {
    id: statement.id, companyId, customerId: customer.id, customerName: customer.name, customerAddress: propertyAddress(customer),
    periodMonth: statement.periodMonth, number: statement.number, status: statement.status,
    displayStatus: paid ? "paid" : statement.status === "sent" ? "sent" : "ready",
    sentAt: statement.sentAt?.toISOString() ?? null, sentById: statement.sentById, communicationId: statement.communicationId,
    pdfObjectKey: statement.pdfObjectKey, poNumber: po, invoices: rows,
    ...statementBranches(branchInputs, branchNames),
    amountDueCents: known ? sumCents(selected.map(i => i.balanceCents!)) : null,
    crmCount: selected.filter(i => i.source === "crm").length, externalCount: selected.filter(i => i.source === "quickbooks").length,
    locked: statement.status !== "draft" || !!statement.communicationId,
    checks: { contractInvoicesInQuickBooks: contractInvoices.every(i => i.status === "issued" && !!i.qboId),
      externalFound: rows.filter(i => i.source === "quickbooks" && !i.missing).length, missingCount: rows.filter(i => i.missing).length },
  };
  return { detail, customer, crm, remote };
}
export async function readStatement(companyId: string, id: string) {
  return db.transaction(async tx => (await statementContext(tx, companyId,
    requireInvoice((await tx.select().from(statements).where(statementScope(companyId, id)))[0]))).detail,
  { isolationLevel: "repeatable read", accessMode: "read only" });
}
export async function listStatements(companyId: string) {
  const rows = await db.select({ id: statements.id }).from(statements).where(eq(statements.companyId, companyId))
    .orderBy(desc(statements.periodMonth), desc(statements.createdAt));
  const result: StatementDetail[] = [];
  for (const row of rows) result.push(await readStatement(companyId, row.id));
  return result;
}
export function statementReady(detail: StatementDetail) {
  if (!detail.invoices.some(i => i.included)) throw new InvoiceError(409, "STATEMENT_EMPTY");
  if (detail.invoices.some(i => i.included && (i.missing || !i.pdfReady || i.balanceCents === null || i.amountCents === null)))
    throw new InvoiceError(409, "STATEMENT_INVOICE_UNAVAILABLE");
}
