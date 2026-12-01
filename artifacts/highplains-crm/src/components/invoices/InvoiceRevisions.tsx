import { Link } from "wouter";
import { useTranslation } from "react-i18next";
import { formatCents } from "@/lib/hardscapeCatalog";
import { formatDenver, invoiceEditorPath, type InvoiceDetailDto } from "@/lib/invoices";

export function RevisionBanner({ invoice }: { invoice: InvoiceDetailDto }) {
  const { t, i18n } = useTranslation();
  if (!invoice.supersedesInvoiceId || invoice.status !== "draft") return null;
  const diff = invoice.revisionChanges;
  return <section className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950" data-testid="revision-banner">
    <p className="font-medium">{t("invoiceRevisions.banner", { revision: invoice.revision, number: invoice.number })}</p>
    <Link href={invoiceEditorPath(invoice.supersedesInvoiceId)} className="underline">{t("invoiceRevisions.viewIssued")}</Link>
    {invoice.paymentState === "partial" && <p role="alert">{t("invoiceRevisions.partial")}</p>}
    {diff && <div className="mt-2 border-t border-amber-200 pt-2" data-testid="revision-diff">
      <strong>{t("invoiceRevisions.changed")}</strong>{" · "}
      {[
        t("invoiceRevisions.linesAdded", { count: diff.added }),
        t("invoiceRevisions.linesRemoved", { count: diff.removed }),
        t("invoiceRevisions.linesChanged", { count: diff.changed }),
      ].join(" · ")}{" · "}
      {formatCents(diff.beforeCents, i18n.language)} → {formatCents(diff.afterCents, i18n.language)}
    </div>}
  </section>;
}

export function RevisionHistory({ invoice }: { invoice: InvoiceDetailDto }) {
  const { t, i18n } = useTranslation();
  if (!invoice.revisions || invoice.revisions.length < 2) return null;
  return <section className="rounded-md border bg-card p-4 text-sm" data-testid="revision-history">
    <h2 className="mb-2 font-semibold">{t("invoiceRevisions.history")}</h2>
    <ol className="space-y-2">{invoice.revisions.map(r => <li key={r.id}>
      <Link href={invoiceEditorPath(r.id)} aria-current={r.id === invoice.id ? "page" : undefined} className="underline">
        {t("invoiceRevisions.rev", { revision: r.revision })} · {t(`invoiceCenter.status.${r.status}`)}
      </Link>
      {r.issuedAt && <span className="block text-xs text-muted-foreground">{t("invoiceRevisions.issued", { date: formatDenver(r.issuedAt, i18n.language) })}</span>}
      {r.pdfObjectKey && <span className="block text-xs text-muted-foreground">{t("invoiceRevisions.storedPdf")}</span>}
    </li>)}</ol>
  </section>;
}
