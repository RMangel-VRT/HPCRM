import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { FilePlus, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

/** Append under the server ticket lock; never send a stale replacement array. */
export function AddTicketDocuments({ ticketId, companyId }: { ticketId: string; companyId: string }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const [uploading, setUploading] = useState(false);

  async function upload(files: File[]) {
    if (busy.current || !files.length) return;
    busy.current = true;
    setUploading(true);
    try {
      for (const file of files) {
        if (file.type !== "application/pdf" || file.size > 20 * 1024 * 1024) {
          throw new Error(t("newTicket.pdfOnly"));
        }
        const headers = { "X-Company-Id": companyId };
        const grant = await apiRequest("POST", "/api/tickets/document-upload-url", undefined, { headers });
        const { uploadURL, objectPath, uploadToken } = await grant.json();
        const stored = await fetch(uploadURL, { method: "PUT", body: file, headers: { "Content-Type": file.type } });
        if (!stored.ok) throw new Error(t("ticketDetail.documentUploadFailed"));
        await apiRequest("PATCH", `/api/tickets/${encodeURIComponent(ticketId)}`, {
          appendDocuments: [{ path: objectPath, uploadToken, fileName: file.name }],
        }, { headers });
        await qc.invalidateQueries({ queryKey: ["/api/tickets", ticketId] });
      }
      toast({ title: t("newTicket.documentAdded") });
    } catch (error) {
      toast({ title: t("ticketDetail.documentUploadFailed"), description: error instanceof Error ? error.message : undefined, variant: "destructive" });
    } finally {
      busy.current = false;
      setUploading(false);
      if (input.current) input.current.value = "";
    }
  }

  return <>
    <input ref={input} type="file" accept=".pdf,application/pdf" multiple className="hidden"
      aria-label={t("ticketDetail.addDocument")} data-testid="input-ticket-documents" disabled={uploading}
      onChange={event => { void upload(Array.from(event.target.files ?? [])); }} />
    <Button type="button" size="sm" variant="outline" disabled={uploading}
      onClick={() => input.current?.click()} data-testid="button-add-ticket-document">
      {uploading ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <FilePlus className="mr-1.5 h-4 w-4" />}
      {t(uploading ? "ticketDetail.uploadingDocuments" : "ticketDetail.addDocument")}
    </Button>
  </>;
}
