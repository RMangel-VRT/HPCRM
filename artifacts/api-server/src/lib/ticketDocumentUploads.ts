import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod/v4";
import { isSeededTicketType } from "../shared/ticketCapabilities";

const documentGrant = z.object({
  path: z.string().regex(/^\/objects\/uploads\/[0-9a-f-]{36}$/i),
  companyId: z.string(), userId: z.string(), expires: z.number(),
}).strict();
const additionsSchema = z.array(z.object({
  path: z.string(), uploadToken: z.string().max(4096), fileName: z.string().trim().min(1).max(255),
}).strict()).min(1).max(20);
type Scope = { companyId: string; userId: string };

function signature(payload: string, sessionId: string) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("Session signing is not configured");
  return createHmac("sha256", secret).update(`ticket-document:${sessionId}:${payload}`).digest("base64url");
}

export function signTicketDocumentUpload(path: string, scope: Scope, sessionId: string, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify(documentGrant.parse({ path, ...scope, expires: now + 3_600_000 }))).toString("base64url");
  return `${payload}.${signature(payload, sessionId)}`;
}

export function supportsTicketDocuments(type: Parameters<typeof isSeededTicketType>[0]) {
  return isSeededTicketType(type, "rfp_request") || isSeededTicketType(type, "estimate_request");
}

/** Validate the entire batch before the caller changes any storage ACL. */
export function ticketDocumentAdditions(value: unknown, scope: Scope, sessionId: string, now = Date.now()) {
  return additionsSchema.parse(value).map(({ path, uploadToken, fileName }) => {
    const [payload, signed, extra] = uploadToken.split(".");
    if (!payload || !signed || extra) throw new Error("Invalid document upload");
    const expected = Buffer.from(signature(payload, sessionId)), actual = Buffer.from(signed);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw new Error("Invalid document upload");
    const grant = documentGrant.parse(JSON.parse(Buffer.from(payload, "base64url").toString()));
    if (grant.path !== path || grant.companyId !== scope.companyId || grant.userId !== scope.userId || grant.expires <= now) {
      throw new Error("Document upload expired or belongs to another session/company");
    }
    return { path, fileName };
  });
}

/** Called with the fresh row under the ticket lock. Retries preserve the original name. */
export function appendTicketDocuments(
  ticket: { documents: string[] | null; documentNames: string[] | null },
  additions: { path: string; fileName: string }[],
) {
  const documents = [...(ticket.documents ?? [])];
  const documentNames = documents.map((_, i) => ticket.documentNames?.[i] ?? `Document ${i + 1}`);
  for (const { path, fileName } of additions) {
    if (documents.includes(path)) continue;
    documents.push(path);
    documentNames.push(fileName);
  }
  return { documents, documentNames };
}
