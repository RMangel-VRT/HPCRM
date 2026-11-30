// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
const mocks = vi.hoisted(() => ({ api: vi.fn(), toast: vi.fn() }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: mocks.api }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
import { AddTicketDocuments } from "./AddTicketDocuments";
let qc: QueryClient;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true }));
  mocks.api.mockResolvedValue({ json: async () => ({ uploadURL: "https://upload.invalid", objectPath: "/objects/uploads/p1", uploadToken: "signed-token" }) });
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const pdf = () => new File(["%PDF"], "Package.pdf", { type: "application/pdf" });
function mount() {
  return render(<QueryClientProvider client={qc}><AddTicketDocuments ticketId="t1" companyId="c1" /></QueryClientProvider>);
}
const choose = (files: File[]) => fireEvent.change(screen.getByTestId("input-ticket-documents"), { target: { files } });
describe("later document uploads", () => {
  it("sends a company-bound append with name and token and refreshes the detail", async () => {
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    mount(); choose([pdf(), pdf()]);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ title: "newTicket.documentAdded" }));
    expect(mocks.api).toHaveBeenCalledWith("POST", "/api/tickets/document-upload-url", undefined, { headers: { "X-Company-Id": "c1" } });
    expect(mocks.api).toHaveBeenCalledWith("PATCH", "/api/tickets/t1", {
      appendDocuments: [{ path: "/objects/uploads/p1", uploadToken: "signed-token", fileName: "Package.pdf" }],
    }, { headers: { "X-Company-Id": "c1" } });
    expect(mocks.api.mock.calls.filter(([method]) => method === "PATCH")).toHaveLength(2);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["/api/tickets", "t1"] });
  });
  it("does not attach failed storage uploads and permits retry", async () => {
    vi.mocked(fetch).mockResolvedValueOnce({ ok: false } as Response);
    mount(); choose([pdf()]);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive" })));
    expect(mocks.api.mock.calls.some(([method]) => method === "PATCH")).toBe(false);
    choose([pdf()]);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ title: "newTicket.documentAdded" }));
  });
  it("refuses non-PDF files before requesting a grant", async () => {
    mount(); choose([new File(["text"], "note.txt", { type: "text/plain" })]);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    expect(mocks.api).not.toHaveBeenCalled();
  });
  it("does not claim success when attachment is rejected", async () => {
    mocks.api.mockImplementation(async (method: string) => {
      if (method === "PATCH") throw new Error("Expired grant");
      return { json: async () => ({ uploadURL: "https://upload.invalid", objectPath: "/objects/uploads/p1", uploadToken: "token" }) };
    });
    mount(); choose([pdf()]);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive" })));
    expect(mocks.toast).not.toHaveBeenCalledWith({ title: "newTicket.documentAdded" });
  });
});
