import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/queryClient";
import { coloradoDay, dateOnly, errorText } from "./contractFormat";
import { DocumentViewDialog } from "./DocumentViewDialog";
import type { DetailTerm, TermDocument } from "./contractTypes";

const KIND_LABEL: Record<string, string> = { signed: "Signed copy", their_form: "Their form", other: "Other", review: "Review", clean: "Clean", clarifications: "Clarifications" };

/** Contract Center itself is restricted to admin/office (including super admins). */
export function SeasonDocuments({ term, terms, selectTerm, refresh }: {
  term: DetailTerm; terms: DetailTerm[]; selectTerm: (id: string) => void; refresh: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const [view, setView] = useState<TermDocument | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rows = [...term.documents, ...(term.coveredBy ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.version - a.version);
  async function coverage(document: TermDocument, value: string) {
    setBusy(document.id); setError(null);
    try {
      await apiRequest("PATCH", `/api/contract-center/documents/${document.id}/coverage`, { coversThroughTermId: value || null });
      await refresh();
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(null); }
  }
  return <>
    {error && <p role="alert" className="text-sm text-destructive" data-testid="error-document-coverage">{error}</p>}
    {!rows.length ? <p className="text-sm text-muted-foreground" data-testid="empty-documents">No files for this season.</p> :
      <div className="overflow-x-auto rounded-md border"><table className="w-full min-w-[26rem] table-fixed text-[13px]" data-testid="table-documents">
        <colgroup><col className="w-[5.5rem]" /><col className="w-[2.5rem]" /><col /><col className="w-[6.5rem]" /><col className="w-[4.75rem]" /></colgroup>
        <thead><tr className="text-left text-xs text-muted-foreground bg-muted/40">
          <th scope="col" className="px-2 py-1.5 font-medium">{t("ci3.kind")}</th><th scope="col" className="px-2 py-1.5 font-medium">{t("ci3.ver")}</th>
          <th scope="col" className="px-2 py-1.5 font-medium">{t("ci3.file")}</th><th scope="col" className="px-2 py-1.5 font-medium">{t("ci3.date")}</th>
          <th scope="col" className="px-2 py-1.5" aria-label={t("ci3.actions")} /></tr></thead>
        <tbody>{rows.map(d => <tr key={d.id} className="border-t align-top" data-testid={`row-document-${d.id}`}>
          <td className="px-2 py-2">{KIND_LABEL[d.kind] ?? d.kind}</td><td className="px-2 py-2 tabular-nums">v{d.version}</td>
          <td className="px-2 py-2 break-words [overflow-wrap:anywhere]">{d.filename}
            {d.uploadedByName && <span className="block text-xs text-muted-foreground" data-testid={`text-uploader-${d.id}`}>{t("ci3.uploadedBy", { name: d.uploadedByName })}</span>}
            {d.fromTermId ? <Button size="sm" variant="link" className="h-auto p-0" onClick={() => selectTerm(d.fromTermId!)} data-testid={`link-source-season-${d.id}`}>
              {t("contractDocuments.from", { season: d.fromSeasonLabel })}
            </Button> : <label className="block text-xs text-muted-foreground">
              {t("contractDocuments.covers")}{" "}
              <select aria-label={t("contractDocuments.coverageFor", { filename: d.filename })} className="max-w-full rounded border bg-background p-1"
                data-testid={`select-coverage-${d.id}`} value={d.coversThroughTermId ?? ""} disabled={busy !== null}
                onChange={e => coverage(d, e.target.value)}>
                <option value="">{t("contractDocuments.thisSeason")}</option>
                {terms.filter(target => target.startDate > term.startDate).sort((a, b) => a.startDate.localeCompare(b.startDate)).map(target =>
                  <option key={target.id} value={target.id}>{term.seasonLabel} → {target.seasonLabel}</option>)}
              </select>
              {busy === d.id && <span role="status">{t("contractDocuments.saving")}</span>}
            </label>}
          </td>
          <td className="px-2 py-2 whitespace-nowrap tabular-nums" data-testid={`text-document-date-${d.id}`}>{dateOnly(coloradoDay(d.createdAt))}</td>
          <td className="px-1 py-1.5 whitespace-nowrap text-right">
            <div className="flex flex-col items-end gap-1">
            <Button size="sm" variant="outline" className="h-7 px-2" onClick={() => setView(d)} data-testid={`button-view-${d.id}`}>{t("contractDocuments.view")}</Button>
            <Button size="sm" variant="ghost" className="h-7 px-1 text-xs" asChild><a href={d.storageObjectPath} download={d.filename} data-testid={`link-download-${d.id}`}>{t("contractDocuments.download")}</a></Button>
            </div>
          </td>
        </tr>)}</tbody>
      </table></div>}
    <DocumentViewDialog document={view} onClose={() => setView(null)} />
  </>;
}
