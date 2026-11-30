import { describe, expect, it } from "vitest";
import { appendTicketDocuments, signTicketDocumentUpload, supportsTicketDocuments, ticketDocumentAdditions } from "./ticketDocumentUploads";
import { signTicketPhotoUpload } from "./ticketPhotoUploads";

const path = "/objects/uploads/11111111-1111-4111-8111-111111111111";
const scope = { companyId: "c1", userId: "u1" };
const now = 1_800_000_000_000;
const input = () => [{ path, fileName: "RFP.pdf", uploadToken: signTicketDocumentUpload(path, scope, "session", now) }];

describe("ticket document grants", () => {
  it("accepts the caller's grant and keeps names aligned on retries", () => {
    const additions = ticketDocumentAdditions(input(), scope, "session", now);
    const ticket = { documents: ["/objects/old"], documentNames: ["Existing.pdf"] };
    const result = appendTicketDocuments(ticket, additions);
    expect(result).toEqual({ documents: ["/objects/old", path], documentNames: ["Existing.pdf", "RFP.pdf"] });
    expect(appendTicketDocuments(result, [...additions, ...additions])).toEqual(result);
    expect(ticket.documents).toEqual(["/objects/old"]);
  });
  it("fills missing legacy names before appending, rather than shifting the new name", () => {
    expect(appendTicketDocuments({ documents: ["old"], documentNames: null }, [{ path, fileName: "New.pdf" }]))
      .toEqual({ documents: ["old", path], documentNames: ["Document 1", "New.pdf"] });
  });
  it("rejects foreign session, company and user and expiry", () => {
    expect(() => ticketDocumentAdditions(input(), scope, "other", now)).toThrow();
    expect(() => ticketDocumentAdditions(input(), { ...scope, companyId: "c2" }, "session", now)).toThrow();
    expect(() => ticketDocumentAdditions(input(), { ...scope, userId: "u2" }, "session", now)).toThrow();
    expect(() => ticketDocumentAdditions(input(), scope, "session", now + 3_600_000)).toThrow();
  });
  it("rejects path substitution, malformed tokens, photo grants, empty names and incomplete batches", () => {
    for (const value of [
      [{ ...input()[0], path: `${path}x` }],
      [{ ...input()[0], uploadToken: "fake.token" }],
      [{ ...input()[0], uploadToken: signTicketPhotoUpload(path, scope, "session", now) }],
      [{ ...input()[0], fileName: " " }],
      [input()[0], { ...input()[0], uploadToken: "invalid" }],
      [], [path],
    ]) expect(() => ticketDocumentAdditions(value, scope, "session", now)).toThrow();
  });
  it("uses the ticket type resolver, never admin work type or conflicting display names", () => {
    expect(supportsTicketDocuments({ name: "Renamed", typeKey: "rfp_request" })).toBe(true);
    expect(supportsTicketDocuments({ name: "Renamed", typeKey: "estimate_request" })).toBe(true);
    expect(supportsTicketDocuments({ name: "RFP Request", typeKey: "todo" })).toBe(false);
    expect(supportsTicketDocuments({ name: "To-Do", typeKey: "todo" })).toBe(false);
  });
});
