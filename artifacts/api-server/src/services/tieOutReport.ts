import { and, eq } from "drizzle-orm";
import { qboConnections, qboItemCache, revenueIncomeAccounts, revenueQboIncomeMonths, revenueQboIncomeYears } from "@workspace/db";
import { formatInvoiceNumber, type ReportDrillLineDto, type TieOutAccountDto, type TieOutInvoiceDto,
  type TieOutReportDto } from "@workspace/db/invoice-contracts";
import { db } from "../db";
import { logger } from "../lib/logger";
import { qboRequest } from "./qboClient";
import { readRevenueByTrade } from "./revenueByTradeReport";

type Issued = Awaited<ReturnType<typeof readRevenueByTrade>>["invoices"][number];

const unreconciled = ({ invoice }: Issued) => !invoice.qboInvoiceId || invoice.qboState !== "reconciled"
  || invoice.paymentState === "voided_in_qbo";
const headOf = ({ invoice, customerName }: Issued) => ({ invoiceId: invoice.id,
  invoiceNumber: formatInvoiceNumber(invoice.invoicePrefix, invoice.invoiceSeq), customerName });
const unreconciledOf = (rows: Issued[]): TieOutInvoiceDto[] => rows.filter(unreconciled).map(row => ({ ...headOf(row),
  qboState: row.invoice.qboState, voidedInQuickBooks: row.invoice.paymentState === "voided_in_qbo" }));
const sum = (lines: ReportDrillLineDto[]) => lines.reduce((n, l) => n + l.amountCents, 0);

/** The account QuickBooks posted these invoices' discount lines to, read from the
 * invoices themselves. Anything but one unambiguous account is "not identified". */
async function discountAccountId(companyId: string, rows: Issued[]): Promise<string | null> {
  const ids = rows.flatMap(({ invoice }) => invoice.totalDiscountCents > 0 && invoice.paymentState !== "voided_in_qbo"
    && invoice.qboInvoiceId && /^[A-Za-z0-9-]+$/.test(invoice.qboInvoiceId) ? [invoice.qboInvoiceId] : []);
  if (!ids.length) return null;
  try {
    const accounts = new Set<string>();
    for (let i = 0; i < ids.length; i += 100) {
      const batch = ids.slice(i, i + 100);
      const query = `SELECT * FROM Invoice WHERE Id IN (${batch.map(id => `'${id}'`).join(",")}) MAXRESULTS 100`;
      const response = await qboRequest(companyId, "GET", `/query?query=${encodeURIComponent(query)}`);
      if (!response.ok) throw new Error(`QuickBooks invoice read failed (${response.status})`);
      const body = await response.json() as { QueryResponse?: { Invoice?: {
        Id?: string; Line?: { DetailType?: string; DiscountLineDetail?: { DiscountAccountRef?: { value?: string } } }[];
      }[] } };
      const found = body.QueryResponse?.Invoice ?? [];
      if (batch.some(id => !found.some(invoice => invoice.Id === id))) return null;
      for (const invoice of found) {
        const discounts = (invoice.Line ?? []).filter(line => line.DetailType === "DiscountLineDetail");
        if (!discounts.length) return null;
        for (const line of discounts) {
          const account = line.DiscountLineDetail?.DiscountAccountRef?.value;
          if (!account) return null;
          accounts.add(account);
        }
      }
    }
    return accounts.size === 1 ? [...accounts][0] : null;
  } catch (cause) {
    logger.warn({ cause, companyId }, "Tie-out could not read the QuickBooks discount account");
    return null;
  }
}

/** RC5: one month of CRM invoiced revenue (RC4's figures) against the stored
 * QuickBooks income, matched by QuickBooks account ID. CRM amounts follow each
 * invoice's frozen item map, never today's links. Never writes to QuickBooks. */
export async function tieOutReport(companyId: string, month: string): Promise<TieOutReportDto> {
  const year = Number(month.slice(0, 4));
  const data = await db.transaction(async tx => {
    const crm = await readRevenueByTrade(tx, companyId, month);
    const [connection] = await tx.select({ status: qboConnections.status }).from(qboConnections)
      .where(eq(qboConnections.companyId, companyId));
    const [loaded] = await tx.select({ fetchedAt: revenueQboIncomeYears.fetchedAt }).from(revenueQboIncomeYears)
      .where(and(eq(revenueQboIncomeYears.companyId, companyId), eq(revenueQboIncomeYears.year, year)));
    const income = await tx.select({ id: revenueQboIncomeMonths.qboAccountId, cents: revenueQboIncomeMonths.amountCents })
      .from(revenueQboIncomeMonths).where(and(eq(revenueQboIncomeMonths.companyId, companyId),
        eq(revenueQboIncomeMonths.month, `${month}-01`)));
    const accounts = await tx.select({ id: revenueIncomeAccounts.qboAccountId, name: revenueIncomeAccounts.accountName })
      .from(revenueIncomeAccounts).where(eq(revenueIncomeAccounts.companyId, companyId));
    const items = await tx.select().from(qboItemCache).where(eq(qboItemCache.companyId, companyId));
    return { ...crm, connected: connection?.status === "connected", loaded, income, accounts, items };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });

  const { report, invoices, connected, loaded } = data;
  const itemById = new Map(data.items.map(item => [item.qboId, item]));
  const reportName = new Map(data.accounts.map(a => [a.id, a.name]));
  const itemAccountName = new Map(data.items.flatMap(i => i.incomeAccountId && i.incomeAccountName
    ? [[i.incomeAccountId, i.incomeAccountName] as const] : []));
  const nameOf = (id: string) => reportName.get(id) ?? itemAccountName.get(id) ?? id;
  const income = new Map(data.income.map(row => [row.id, row.cents]));
  const qboCents = (id: string) => loaded ? income.get(id) ?? 0 : null;
  const invoiceById = new Map(invoices.map(row => [row.invoice.id, row]));

  const byAccount = new Map<string, ReportDrillLineDto[]>();
  const unknown = new Map<"no_account" | "no_item", { items: Set<string>; lines: ReportDrillLineDto[] }>();
  for (const { category, kind: _kind, ...line } of report.cells.flatMap(cell => cell.lines)) {
    const map = invoiceById.get(line.invoiceId)!.invoice.qboItemMap;
    // The same plants fallback the push applies.
    const itemId = map?.[category] ?? (category === "plants" ? map?.landscape_materials : undefined);
    const accountId = itemId ? itemById.get(itemId)?.incomeAccountId : null;
    if (accountId) {
      byAccount.set(accountId, [...byAccount.get(accountId) ?? [], line]);
      continue;
    }
    const reason = itemId ? "no_account" : "no_item";
    const group = unknown.get(reason) ?? { items: new Set<string>(), lines: [] };
    if (itemId) group.items.add(itemById.get(itemId)?.name ?? itemId);
    group.lines.push(line);
    unknown.set(reason, group);
  }
  const discounted = invoices.filter(row => row.invoice.totalDiscountCents > 0);

  const identified = loaded && connected ? await discountAccountId(companyId, discounted) : null;
  // Only an account the Profit and Loss report knows as income can be compared.
  const discountId = identified && reportName.has(identified) ? identified : null;
  const inAccount = !!discountId && byAccount.has(discountId);
  if (inAccount) byAccount.get(discountId)!.push(...discounted.map(row => ({
    id: `${row.invoice.id}:total_discount`, ...headOf(row),
    description: row.invoice.totalDiscountLabel || "Discount", reportCategory: "Discounts",
    amountCents: -row.invoice.totalDiscountCents,
  })));

  const accounts: TieOutAccountDto[] = [...byAccount].map(([accountId, lines]) => {
    const rows = [...new Set(lines.map(l => l.invoiceId))].map(id => invoiceById.get(id)!);
    return { accountId, name: nameOf(accountId), crmCents: sum(lines), qboCents: qboCents(accountId), lines,
      unreconciled: unreconciledOf(rows) };
  }).sort((a, b) => a.name.localeCompare(b.name) || a.accountId.localeCompare(b.accountId));

  const outside = [...income].filter(([id, cents]) => cents !== 0 && !byAccount.has(id) && id !== discountId)
    .map(([accountId, cents]) => ({ accountId, name: nameOf(accountId), qboCents: cents }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.accountId.localeCompare(b.accountId));

  return {
    month, connected, loadedAt: loaded?.fetchedAt.toISOString() ?? null,
    hasQboIncome: data.income.some(row => row.cents !== 0),
    accounts, outside,
    unknown: (["no_account", "no_item"] as const).flatMap(reason => {
      const group = unknown.get(reason);
      return group ? [{ reason, crmCents: sum(group.lines), items: [...group.items].sort(), lines: group.lines }] : [];
    }),
    discount: {
      crmCents: 0 - report.discountCents,
      status: inAccount ? "in_account" : discountId ? "compared" : "not_compared",
      accountId: discountId, name: discountId ? nameOf(discountId) : null,
      qboCents: discountId && !inAccount ? qboCents(discountId) : null,
      unreconciled: unreconciledOf(discounted),
    },
  };
}
