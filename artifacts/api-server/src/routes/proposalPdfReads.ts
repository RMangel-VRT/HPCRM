import type { Express, Response } from "express";
import type { ProposalFile, ProposalVersionWithUser, ProposalWithDetails } from "@workspace/db";
import type { UserWithContext } from "../auth";
import { estimateAccess } from "../lib/estimateAccess";

type PdfSources = {
  getProposal(id: string, companyId: string): Promise<ProposalWithDetails | undefined>;
  getVersion(id: string, companyId: string): Promise<ProposalVersionWithUser | undefined>;
  loadStoredPdf(path: string): Promise<Buffer>;
};

const SAFE_INLINE_TYPES = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp", "image/gif"]);

function sanitizeFilename(s: string, length: number): string {
  return s.replace(/[/\\:*?"<>|]/g, "-").trim().substring(0, length);
}

function isPdfAttachment(file: ProposalFile): boolean {
  return file.fileType === "estimate_pdf" || file.mimeType === "application/pdf" || /\.pdf$/i.test(file.filename);
}

function sendBinary(
  res: Response,
  bytes: Buffer,
  contentType: string,
  filename: string,
  inline: boolean,
) {
  const safeName = sanitizeFilename(filename, 140) || "document";
  const allowInline = inline && SAFE_INLINE_TYPES.has(contentType);
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "sandbox");
  res.type(contentType);
  res.setHeader(
    "Content-Disposition",
    `${allowInline ? "inline" : "attachment"}; filename="${safeName.replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
  );
  res.end(bytes);
}

function sendPdf(res: Response, bytes: Buffer, proposal: ProposalWithDetails, inline: boolean, version?: ProposalVersionWithUser) {
  const title = sanitizeFilename(proposal.title || "", 80) || "Proposal";
  const customer = sanitizeFilename(proposal.customerName || "", 60) || "Client";
  const date = (version?.proposalDate || proposal.proposalDate || new Date().toISOString()).slice(0, 10);
  const filename = `${title} - ${customer}${version ? ` - v${version.versionNumber}` : ""} - ${date}.pdf`;
  sendBinary(res, bytes, "application/pdf", filename, inline);
}

export function registerProposalPdfReads(app: Express, sources: PdfSources) {
  async function sendStoredVersion(res: Response, proposal: ProposalWithDetails, version: ProposalVersionWithUser, inline: boolean): Promise<void> {
    let bytes: Buffer;
    try {
      bytes = await sources.loadStoredPdf(version.pdfStoragePath);
    } catch (err) {
      res.req.log?.error({ err }, "Could not read stored proposal PDF");
      res.status(500).send("Failed to retrieve the stored proposal PDF.");
      return;
    }
    sendPdf(res, bytes, proposal, inline, version);
  }

  /**
   * Read-only legacy proposal PDF endpoint.
   * Serves stored final PDF if present, else stored uploaded PDF file.
   * Never renders a new PDF through any proposal generator.
   */
  app.get("/api/proposals/:id/pdf", estimateAccess, async (req, res): Promise<void> => {
    const { activeCompanyId } = req.user as UserWithContext;
    const { id } = req.params;
    const proposal = typeof id === "string" ? await sources.getProposal(id, activeCompanyId) : undefined;
    if (!proposal) { res.status(404).send("Proposal not found"); return; }
    const inline = req.query.inline === "1";

    const latest = proposal.versions
      .filter(v => v.companyId === activeCompanyId && !!v.pdfStoragePath)
      .reduce<ProposalVersionWithUser | undefined>((max, v) => !max || v.versionNumber > max.versionNumber ? v : max, undefined);
    if (latest) {
      return sendStoredVersion(res, proposal, latest, inline);
    }

    const storedPdfFile = proposal.files.find(f => f.companyId === activeCompanyId && isPdfAttachment(f) && !!f.storageObjectPath);
    if (storedPdfFile) {
      let bytes: Buffer;
      try {
        bytes = await sources.loadStoredPdf(storedPdfFile.storageObjectPath);
      } catch (err) {
        res.req.log?.error({ err }, "Could not read stored proposal attachment PDF");
        res.status(500).send("Failed to retrieve the stored proposal PDF.");
        return;
      }
      sendBinary(res, bytes, "application/pdf", storedPdfFile.filename || "proposal.pdf", inline);
      return;
    }

    res.status(404).send("No stored proposal PDF is available.");
  });

  app.get("/api/proposals/:id/versions/:versionId/download", estimateAccess, async (req, res): Promise<void> => {
    const { activeCompanyId } = req.user as UserWithContext;
    const { id, versionId } = req.params;
    const version = typeof versionId === "string" ? await sources.getVersion(versionId, activeCompanyId) : undefined;
    if (typeof id !== "string" || !version || version.proposalId !== id) { res.status(404).send("Version not found"); return; }
    const proposal = await sources.getProposal(id, activeCompanyId);
    if (!proposal) { res.status(404).send("Proposal not found"); return; }
    return sendStoredVersion(res, proposal, version, req.query.inline === "1");
  });

  app.get("/api/proposals/:id/files/:fileId/download", estimateAccess, async (req, res): Promise<void> => {
    const { activeCompanyId } = req.user as UserWithContext;
    const { id, fileId } = req.params;
    const proposal = typeof id === "string" ? await sources.getProposal(id, activeCompanyId) : undefined;
    if (!proposal) { res.status(404).send("Proposal not found"); return; }
    const file = typeof fileId === "string"
      ? proposal.files.find(f => f.id === fileId && f.companyId === activeCompanyId)
      : undefined;
    if (!file || !file.storageObjectPath) { res.status(404).send("File not found"); return; }

    let bytes: Buffer;
    try {
      bytes = await sources.loadStoredPdf(file.storageObjectPath);
    } catch (err) {
      res.req.log?.error({ err }, "Could not read stored proposal attachment");
      res.status(500).send("Failed to retrieve the stored proposal file.");
      return;
    }
    const contentType = file.mimeType || (isPdfAttachment(file) ? "application/pdf" : "application/octet-stream");
    sendBinary(res, bytes, contentType, file.filename || "attachment", req.query.inline === "1");
  });
}
