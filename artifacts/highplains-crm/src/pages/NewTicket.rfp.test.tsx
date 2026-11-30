// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
const fx = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/hooks/use-breadcrumbs", () => ({ useSetBreadcrumbs: () => {} }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1", activeCompanyId: "c1", accessRole: "admin" } }) }));
vi.mock("react-leaflet", () => ({ MapContainer: () => null, TileLayer: () => null, Marker: () => null, useMapEvents: () => {}, useMap: () => ({ setView: () => {} }) }));
vi.mock("@/lib/queryClient", async original => ({ ...await original<typeof import("@/lib/queryClient")>(), apiRequest: fx.api }));
vi.mock("@/components/ui/select", () => ({
  Select: ({ children, value, onValueChange }: any) => <select value={value ?? ""} onChange={e => onValueChange(e.target.value)}>{children}</select>,
  SelectTrigger: ({ children, ...props }: any) => <option value="" disabled {...props}>{children}</option>,
  SelectValue: ({ placeholder }: any) => <>{placeholder}</>,
  SelectContent: ({ children }: any) => <>{children}</>,
  SelectItem: ({ children, value }: any) => <option value={value}>{children}</option>,
}));
vi.mock("@tanstack/react-query", async original => ({
  ...await original<typeof import("@tanstack/react-query")>(),
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({
    data: queryKey[0] === "/api/ticket-types" ? [
      { id: "rfp", name: "Renamed RFP", typeKey: "rfp_request", isActive: "true" },
      { id: "estimate", name: "Estimate Request", typeKey: "estimate_request", isActive: "true" },
    ] : queryKey[0] === "/api/customers" ? { customers: [{ id: "customer", name: "Test property" }] }
      : queryKey[0] === "/api/companies/users" ? [{ companyUser: { role: "admin", userId: "u1" }, user: { name: "Test office" } }] : [],
    isSuccess: true,
  }),
}));
import i18n from "@/i18n";
import NewTicket from "./NewTicket";
beforeEach(() => {
  window.history.replaceState({}, "", "/dashboard/tickets/new?customerId=customer");
  fx.api.mockReset().mockImplementation(async (_method, url) => ({
    json: async () => url.includes("upload-url") ? { uploadURL: "https://upload.invalid", objectPath: "/objects/uploads/package", uploadToken: "token" } : { id: "created" },
  }));
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
async function mount(language: string) {
  await i18n.changeLanguage(language);
  render(<QueryClientProvider client={new QueryClient()}><Router><NewTicket /></Router></QueryClientProvider>);
  fireEvent.click(screen.getByTestId("card-worktype-rfp"));
  await screen.findByTestId("input-response-due");
}
function select(testId: string, value: string) {
  fireEvent.change(screen.getByTestId(testId).closest("select")!, { target: { value } });
}
describe.each(["en", "es"])("RFP creation in %s", language => {
  it("shows documents but no photos and blocks an empty Response due inline", async () => {
    await mount(language);
    expect(screen.getByLabelText(i18n.t("newTicket.responseDue"), { exact: false })).toBeTruthy();
    expect(screen.getByTestId("dropzone-document")).toBeTruthy();
    expect(screen.queryByTestId("button-choose-photo")).toBeNull();
    select("select-service-request-type", "Maintenance only");
    select("select-assigned-to", "u1");
    fireEvent.click(screen.getByTestId("button-create-ticket"));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", i18n.t("newTicket.responseDueRequired"));
    expect(fx.api).not.toHaveBeenCalled();
  });
  it("posts the package and a calendar-only workflow answer without setting dueDate", async () => {
    await mount(language);
    select("select-service-request-type", "Maintenance only");
    select("select-assigned-to", "u1");
    fireEvent.change(screen.getByTestId("input-response-due"), { target: { value: "2026-12-15" } });
    const input = document.getElementById("document-picker")!;
    fireEvent.change(input, { target: { files: [new File(["%PDF"], "RFP package.pdf", { type: "application/pdf" })] } });
    await screen.findByTestId("text-document-name-0");
    await waitFor(() => expect((screen.getByTestId("button-create-ticket") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("button-create-ticket"));
    await waitFor(() => expect(fx.api).toHaveBeenCalledWith("POST", "/api/tickets", expect.objectContaining({
      ticketTypeId: "rfp", workType: "admin", documents: ["/objects/uploads/package"], documentNames: ["RFP package.pdf"],
      photos: null, dueDate: null, initialFieldValues: { service_request_type: "Maintenance only", proposal_due_date: "2026-12-15" },
    }), { headers: { "X-Company-Id": "c1" } }));
  });
});
