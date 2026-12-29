import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation } from "@tanstack/react-query";
import { Download, Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DocumentPdfPreviewDialog, triggerDownload } from "@/components/estimates/PdfPreviewDialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { apiErrorText } from "@/lib/snow";
import type { SnowSheetBlock } from "../../../../../lib/db/src/snowGuideContracts";

const responseFilename = (response: Response) => {
  const encoded = response.headers.get("Content-Disposition")?.match(/filename\*=UTF-8''([^;]+)/)?.[1];
  return encoded ? decodeURIComponent(encoded) : undefined;
};

/** SG4: Preview and Download of one property's customer sheet. The server decides availability. */
export function SnowCustomerSheet({ companyId, seasonId, seasonName, customerId, name, block, preview = false }: {
  companyId: string; seasonId: string; seasonName: string; customerId: string; name: string;
  block: SnowSheetBlock | null; preview?: boolean;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const url = `/api/snow/guide/${encodeURIComponent(customerId)}/customer-sheet?season=${encodeURIComponent(seasonId)}`;
  const fallback = `Snow Storm Guide - ${name} - ${seasonName}.pdf`;
  const download = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("GET", `${url}&download=1`, undefined, { headers: { "X-Company-Id": companyId } });
      const href = URL.createObjectURL(await response.blob());
      try { triggerDownload(href, responseFilename(response) ?? fallback); }
      // Keep the blob available until the browser has started the download.
      finally { window.setTimeout(() => URL.revokeObjectURL(href), 1000); }
    },
    onError: e => {
      const message = apiErrorText(e);
      toast({
        title: t("snow.guide.sheet.failed"), variant: "destructive",
        description: message === "DOCUMENT_RENDERER_UNAVAILABLE" ? t("documents.engine.previewUnavailable") : message,
      });
    },
  });
  const reason = block ? t(`snow.guide.sheet.blocked.${block}`) : null;
  return (
    <div className={preview ? "space-y-1" : "mt-1 max-w-24 space-y-1"} data-testid={`customer-sheet-${customerId}`}>
      <div className="flex flex-wrap items-center gap-2">
        {preview && (
          <Button size="sm" variant="outline" disabled={!!block} onClick={() => setOpen(true)} data-testid="button-sheet-preview">
            <Eye className="mr-1.5 h-3.5 w-3.5" />{t("snow.guide.sheet.preview")}
          </Button>
        )}
        <Button size="sm" variant={preview ? "outline" : "ghost"} className={preview ? undefined : "h-auto p-0 text-primary"} disabled={!!block || download.isPending}
          title={preview ? undefined : t("snow.guide.sheet.downloadFor", { name })} onClick={() => download.mutate()}
          aria-label={t("snow.guide.sheet.downloadFor", { name })} data-testid={`button-sheet-download-${customerId}`}>
          <Download className="mr-1.5 h-3.5 w-3.5" />{t("snow.guide.sheet.download")}
        </Button>
      </div>
      {reason && <p className="text-xs text-muted-foreground" data-testid={`sheet-reason-${customerId}`}>{reason}</p>}
      {open && !block && (
        <DocumentPdfPreviewDialog open onClose={() => setOpen(false)} companyId={companyId} url={url}
          fallbackFilename={fallback} filenameFromResponse={responseFilename}
          title={() => t("snow.guide.sheet.title")} description={t("snow.guide.sheet.description")}
          frameTitle={t("snow.guide.sheet.frame", { name })} />
      )}
    </div>
  );
}
