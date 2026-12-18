// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import i18n from "@/i18n";
import type { TicketWorkDto } from "@shared/schema";
import { RecordWorkDialog } from "./RecordWorkDialog";
import { WorkRecordedCard } from "./WorkRecordedCard";

const mockUser = vi.hoisted(() => ({
  current: {
    id: "user-1",
    activeCompanyId: "co-1",
    activeRole: "admin",
    accessRole: "admin",
    activeTags: [] as string[],
  },
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: mockUser.current }),
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

function makeWorkDto(overrides: Partial<TicketWorkDto> = {}): TicketWorkDto {
  return {
    ticketId: "t-1",
    workDate: null,
    defaultWorkDate: "2026-12-06",
    laborHours: null,
    laborRateKey: null,
    resolvedLaborRate: {
      rateKey: "rate_general_labor",
      label: "General labor",
      unit: "HR",
      rateCents: 7500,
      priceText: null,
      source: "contract",
      line: "landscape",
    },
    laborRates: [
      {
        rateKey: "rate_general_labor",
        label: "General labor",
        unit: "HR",
        rateCents: 7500,
        priceText: null,
        source: "contract",
        line: "landscape",
      },
    ],
    lines: [],
    summary: null,
    internalNotes: null,
    photoKeys: [],
    recommendations: null,
    materialsUsedLegacy: null,
    editable: true,
    editLockReason: null,
    ...overrides,
  };
}

function renderWithProviders(ui: React.ReactElement) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={qc}>{ui}</QueryClientProvider>
    </I18nextProvider>,
  );
}

describe("RecordWorkDialog & WorkRecordedCard (TJ2)", () => {
  const fetchSpy = vi.fn();

  beforeEach(() => {
    fetchSpy.mockReset();
    vi.stubGlobal("fetch", fetchSpy);
    mockUser.current = {
      id: "user-1",
      activeCompanyId: "co-1",
      activeRole: "admin",
      accessRole: "admin",
      activeTags: [],
    };
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("titles the dialog by stage and completes the Dec 8 Christmas Lights flow ($275.44)", async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => makeWorkDto({ workDate: "2026-12-06", laborHours: "2.00" }),
      text: async () => "",
    });

    const onOpenChange = vi.fn();
    renderWithProviders(
      <RecordWorkDialog
        open={true}
        onOpenChange={onOpenChange}
        ticketId="t-1"
        companyId="co-1"
        customerId="cust-1"
        ticketTitle="Hang Christmas lights"
        ticketDescription="Main entry"
        mode="log_completed"
        workData={makeWorkDto()}
        completionPhotoUrls={[]}
      />,
    );

    expect(screen.getByTestId("record-work-dialog-title").textContent).toBe("Log completed work");

    // Enter 2 labor hours -> $150.00
    fireEvent.change(screen.getByTestId("input-record-work-hours"), { target: { value: "2" } });
    expect(screen.getByTestId("record-work-rate-summary").textContent).toContain("$75.00/hr");
    expect(screen.getByTestId("record-work-rate-summary").textContent).toContain("$150.00");
    expect(screen.getByTestId("record-work-rate-summary").textContent).toContain("season rate");

    // Add custom item: Christmas lights and garland, 1 EA, $125.44
    fireEvent.click(screen.getByTestId("button-add-custom-item"));
    fireEvent.change(screen.getByTestId("input-custom-item-name"), { target: { value: "Christmas lights and garland" } });
    fireEvent.change(screen.getByTestId("input-custom-item-price"), { target: { value: "125.44" } });
    fireEvent.click(screen.getByTestId("button-confirm-custom-item"));

    // Footer shows $275.44
    expect(screen.getByTestId("record-work-running-total").textContent).toContain("$275.44");

    // Save sends PUT /api/tickets/t-1/work with accept_skip_and_record
    fireEvent.click(screen.getByTestId("button-save-record-work"));
    await waitFor(() => {
      const putCall = fetchSpy.mock.calls.find(
        ([url, init]) => String(url).includes("/api/tickets/t-1/work") && init?.method === "PUT",
      );
      expect(putCall).toBeTruthy();
      const body = JSON.parse(putCall![1].body as string);
      expect(body.workDate).toBe("2026-12-06");
      expect(body.laborHours).toBe("2");
      expect(body.advance).toBe("accept_skip_and_record");
      expect(body.lines).toHaveLength(1);
      expect(body.lines[0]).toMatchObject({
        lineType: "custom",
        name: "Christmas lights and garland",
        quantity: "1",
        unit: "EA",
        unitPriceCents: 12544,
        category: "landscape_materials",
        priceSource: "custom",
      });
    });
  });

  it("uses invoice-authorized picker endpoints for billing-tagged users and never queries estimates or labor", async () => {
    mockUser.current = {
      id: "user-billing",
      activeCompanyId: "co-1",
      activeRole: "field",
      accessRole: "field",
      activeTags: ["billing"],
    };

    fetchSpy.mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        String(url).includes("/hardscape") || String(url).includes("/irrigation")
          ? { items: [], categories: [], brands: [] }
          : [],
      text: async () => "",
    }));

    renderWithProviders(
      <RecordWorkDialog
        open={true}
        onOpenChange={vi.fn()}
        ticketId="t-1"
        companyId="co-1"
        customerId="cust-1"
        ticketTitle="Mulch bed"
        ticketDescription={null}
        mode="record_from_scheduled"
        workData={makeWorkDto()}
        completionPhotoUrls={[]}
      />,
    );

    expect(screen.getByTestId("record-work-dialog-title").textContent).toBe("Record work");

    const searchInput = screen.getByTestId("input-section-search-ticket-work-t-1");
    fireEvent.change(searchInput, { target: { value: "mulch" } });

    await waitFor(() => {
      const urls = fetchSpy.mock.calls.map(([u]) => String(u));
      expect(urls.some((u) => u.startsWith("/api/invoices/picker/"))).toBe(true);
    });

    const urls = fetchSpy.mock.calls.map(([u]) => String(u));
    expect(urls.some((u) => u.includes("/api/estimates/"))).toBe(false);
    expect(urls.some((u) => u.includes("labor-rates"))).toBe(false);
  });

  it("renders WorkRecordedCard with $275.44 total, read-only legacy materials, and locked state when invoice is issued", () => {
    renderWithProviders(
      <WorkRecordedCard
        workData={makeWorkDto({
          workDate: "2026-12-06",
          laborHours: "2.00",
          lines: [
            {
              id: "wl-1",
              companyId: "co-1",
              ticketId: "t-1",
              lineType: "custom",
              catalogRef: null,
              name: "Christmas lights and garland",
              detail: null,
              quantity: "1.000",
              unit: "EA",
              unitPriceCents: 12544,
              category: "landscape_materials",
              priceSource: "custom",
              sortOrder: 0,
              createdById: "user-1",
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ],
          summary: "Hung lights",
          materialsUsedLegacy: "Old box of clips",
          editable: false,
          editLockReason: "WORK_LOCKED",
        })}
        completionPhotoUrls={[]}
        canEdit={true}
        onEdit={vi.fn()}
      />,
    );

    expect(screen.getByTestId("work-recorded-total").textContent).toContain("$275.44");
    expect(screen.getByTestId("work-recorded-legacy-materials").textContent).toContain("Materials (older note)");
    expect(screen.getByTestId("work-recorded-legacy-materials").textContent).toContain("Old box of clips");
    expect(screen.getByTestId("badge-work-locked")).toBeTruthy();
    expect(screen.queryByTestId("button-edit-work-recorded")).toBeNull();
  });

  it("blocks Save on invalid inline line price and preserves unsaved edits across workData refetches", () => {
    const initialWork = makeWorkDto({
      laborHours: "2.00",
      lines: [
        {
          id: "line-1",
          companyId: "co-1",
          ticketId: "t-1",
          lineType: "custom",
          catalogRef: null,
          name: "Christmas lights",
          detail: null,
          quantity: "1",
          unit: "EA",
          unitPriceCents: 12544,
          category: "landscape_materials",
          priceSource: "custom",
          sortOrder: 0,
        },
      ],
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <RecordWorkDialog
          open={true}
          onOpenChange={vi.fn()}
          ticketId="t-1"
          companyId="co-1"
          customerId="cust-1"
          ticketTitle="Hang Christmas lights"
          ticketDescription={null}
          mode="edit"
          workData={initialWork}
          completionPhotoUrls={[]}
        />
      </QueryClientProvider>,
    );

    const hoursInput = screen.getByTestId("input-record-work-hours") as HTMLInputElement;
    fireEvent.change(hoursInput, { target: { value: "3.5" } });
    expect(hoursInput.value).toBe("3.5");

    // Simulate a background refetch passing a fresh workData object while open
    rerender(
      <QueryClientProvider client={qc}>
        <RecordWorkDialog
          open={true}
          onOpenChange={vi.fn()}
          ticketId="t-1"
          companyId="co-1"
          customerId="cust-1"
          ticketTitle="Hang Christmas lights"
          ticketDescription={null}
          mode="edit"
          workData={{ ...initialWork }}
          completionPhotoUrls={[]}
        />
      </QueryClientProvider>,
    );
    expect((screen.getByTestId("input-record-work-hours") as HTMLInputElement).value).toBe("3.5");

    // Clearing the line's price input disables Save instead of silently keeping old unitPriceCents
    const priceInput = screen.getByTestId("input-line-price-0") as HTMLInputElement;
    fireEvent.change(priceInput, { target: { value: "" } });
    expect((screen.getByTestId("button-save-record-work") as HTMLButtonElement).disabled).toBe(true);

    // Entering a valid price re-enables Save
    fireEvent.change(priceInput, { target: { value: "99.50" } });
    expect((screen.getByTestId("button-save-record-work") as HTMLButtonElement).disabled).toBe(false);
  });
});
