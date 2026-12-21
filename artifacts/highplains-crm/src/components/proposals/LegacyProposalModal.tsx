import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Download, FileText } from "lucide-react";
import type { ProposalFile, ProposalPlantItem, ProposalVersionWithUser, ProposalWithDetails } from "@shared/schema";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { DisplayStatusBadge, displayStatus } from "@/components/customer/page";
import { PdfPixelPreview } from "@/components/companyDocuments/DocumentPreview";
import { companyRequest } from "@/components/companyDocuments/companyDocumentsApi";
import { formatCalendarDate } from "@/lib/estimateBuilder";

function isPdfFile(file: ProposalFile): boolean {
  return file.fileType === "estimate_pdf" || file.mimeType === "application/pdf" || /\.pdf$/i.test(file.filename);
}

function isImageFile(file: ProposalFile): boolean {
  return (file.mimeType?.startsWith("image/") ?? false) || /\.(png|jpe?g|webp|gif)$/i.test(file.filename);
}

function AuthenticatedImagePreview({ url, alt, companyId }: { url: string; alt: string; companyId: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let disposed = false;
    let objectUrl: string | undefined;
    const controller = new AbortController();
    setSrc(null);
    setFailed(false);
    void (async () => {
      const response = await companyRequest(companyId, "GET", url, undefined, controller.signal);
      const blob = await response.blob();
      if (!disposed) {
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      }
    })().catch(() => {
      if (!disposed) setFailed(true);
    });
    return () => {
      disposed = true;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url, companyId]);

  if (failed || !src) return null;
  return <img src={src} alt={alt} className="max-h-72 w-auto rounded border bg-card object-contain" />;
}

export function LegacyProposalModal({
  proposal,
  companyId,
  onClose,
}: {
  proposal: ProposalWithDetails | null;
  companyId: string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();

  const resolved = useMemo(() => {
    if (!proposal) return null;
    const encodedId = encodeURIComponent(proposal.id);
    const versions = (proposal.versions ?? []) as ProposalVersionWithUser[];
    const latestVersion = versions
      .filter(v => !!v.pdfStoragePath)
      .reduce<ProposalVersionWithUser | undefined>((max, v) => (!max || v.versionNumber > max.versionNumber ? v : max), undefined);

    const files = (proposal.files ?? []) as ProposalFile[];
    const storedPdfFile = files.find(f => isPdfFile(f) && !!f.storageObjectPath);
    const imageFiles = files.filter(f => isImageFile(f) && !!f.storageObjectPath);

    let pdfDownloadUrl: string | null = null;
    if (latestVersion) {
      pdfDownloadUrl = `/api/proposals/${encodedId}/versions/${encodeURIComponent(latestVersion.id)}/download`;
    } else if (storedPdfFile) {
      pdfDownloadUrl = `/api/proposals/${encodedId}/files/${encodeURIComponent(storedPdfFile.id)}/download`;
    }

    const fileDownloadUrl = (fileId: string) =>
      `/api/proposals/${encodedId}/files/${encodeURIComponent(fileId)}/download`;

    return {
      files,
      imageFiles,
      pdfDownloadUrl,
      pdfPreviewUrl: pdfDownloadUrl ? `${pdfDownloadUrl}?inline=1` : null,
      fileDownloadUrl,
    };
  }, [proposal]);

  const formattedDate = proposal?.proposalDate
    ? formatCalendarDate(proposal.proposalDate, i18n.language)
    : "—";

  const linkedTicketText = proposal?.ticketTitle
    || (proposal?.estimateNumber ? `#${proposal.estimateNumber}` : null);

  return (
    <Dialog open={!!proposal} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-4xl max-h-[90vh] flex flex-col overflow-hidden" data-testid="dialog-legacy-proposal">
        {proposal && resolved && (
          <>
            <DialogHeader className="space-y-2 border-b pb-3">
              <div className="flex flex-wrap items-center gap-2 pr-6">
                <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground" data-testid="text-legacy-proposal-eyebrow">
                  {t("proposals.legacyModal.eyebrow")}
                </span>
                {proposal.proposalNumber && (
                  <span className="font-mono text-xs text-muted-foreground" data-testid="text-legacy-proposal-number">
                    {proposal.proposalNumber}
                  </span>
                )}
                <DisplayStatusBadge status={displayStatus("proposal", proposal.status)} testId="badge-legacy-proposal-status" />
              </div>
              <DialogTitle className="text-lg" data-testid="text-legacy-proposal-title">
                {proposal.title}
              </DialogTitle>
              <DialogDescription asChild>
                <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted-foreground">
                  <div>
                    <dt className="inline font-medium text-foreground">{t("common.customer")}: </dt>
                    <dd className="inline" data-testid="text-legacy-proposal-customer">{proposal.customerName || "—"}</dd>
                  </div>
                  <div>
                    <dt className="inline font-medium text-foreground">{t("common.date")}: </dt>
                    <dd className="inline" data-testid="text-legacy-proposal-date">{formattedDate}</dd>
                  </div>
                  {linkedTicketText && (
                    <div>
                      <dt className="inline font-medium text-foreground">{t("proposals.legacyModal.linkedTicket")}: </dt>
                      <dd className="inline" data-testid="text-legacy-proposal-ticket">{linkedTicketText}</dd>
                    </div>
                  )}
                </dl>
              </DialogDescription>
            </DialogHeader>

            <div className="flex-1 min-h-0 overflow-y-auto space-y-4 py-2">
              {resolved.pdfPreviewUrl ? (
                <PdfPixelPreview
                  url={resolved.pdfPreviewUrl}
                  companyId={companyId}
                  label={proposal.title}
                  reloadKey={proposal.id}
                  testId="legacy-proposal-pdf-preview"
                />
              ) : (
                <div className="space-y-4" data-testid="legacy-proposal-text-fallback">
                  {resolved.imageFiles.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {resolved.imageFiles.map((file) => (
                        <figure key={file.id} className="space-y-1 rounded-md border p-2 bg-muted/20">
                          <AuthenticatedImagePreview
                            url={`${resolved.fileDownloadUrl(file.id)}?inline=1`}
                            alt={file.caption || file.filename}
                            companyId={companyId}
                          />
                          <figcaption className="text-xs text-muted-foreground truncate">
                            {file.caption || file.filename}
                          </figcaption>
                        </figure>
                      ))}
                    </div>
                  )}

                  <div className="rounded-md border bg-muted/20 p-4 space-y-3 text-sm">
                    <div className="flex items-center gap-2 text-muted-foreground">
                      <FileText className="h-4 w-4 shrink-0" />
                      <span>{t("proposals.legacyModal.noStoredPdf")}</span>
                    </div>
                    {proposal.scopeOfWork ? (
                      <div>
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-1">
                          {t("proposals.scopeOfWork")}
                        </h3>
                        <p className="whitespace-pre-wrap" data-testid="text-legacy-proposal-scope">
                          {proposal.scopeOfWork}
                        </p>
                      </div>
                    ) : (
                      <p className="text-muted-foreground" data-testid="text-legacy-proposal-no-scope">
                        {t("proposals.legacyModal.noScope")}
                      </p>
                    )}
                    {proposal.plantItems && proposal.plantItems.length > 0 && (
                      <div>
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-1">
                          {t("proposals.legacyModal.plantItems")}
                        </h3>
                        <ul className="list-disc pl-5 space-y-0.5">
                          {(proposal.plantItems as ProposalPlantItem[]).map((item) => (
                            <li key={item.id}>
                              {item.quantity} × {item.nameSnapshot}
                              {item.sizeSnapshot ? ` (${item.sizeSnapshot})` : ""}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {(resolved.pdfDownloadUrl || resolved.files.length > 0) && (
              <div className="border-t pt-3 flex flex-wrap items-center gap-2" data-testid="legacy-proposal-actions">
                {resolved.pdfDownloadUrl && (
                  <Button asChild size="sm" variant="default">
                    <a
                      href={resolved.pdfDownloadUrl}
                      download
                      data-testid="button-legacy-download-pdf"
                    >
                      <Download className="mr-2 h-4 w-4" />
                      {t("proposals.downloadPdf")}
                    </a>
                  </Button>
                )}
                {resolved.files.map((file) => (
                  <Button key={file.id} asChild size="sm" variant="outline">
                    <a
                      href={resolved.fileDownloadUrl(file.id)}
                      download={file.filename}
                      data-testid={`button-legacy-download-file-${file.id}`}
                    >
                      <Download className="mr-2 h-4 w-4" />
                      {t("proposals.legacyModal.downloadFile", { name: file.filename })}
                    </a>
                  </Button>
                ))}
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
