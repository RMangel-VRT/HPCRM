// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@/i18n";
import i18n from "@/i18n";
import { advanceLinkedTicket, linkedTicketEvent } from "@/lib/advanceLinkedTicket";

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: mocks.api }));

import {
  TicketLinkDialog,
  UnlinkTicketDialog,
  WorkLocationConflictDialog,
} from "./EstimateTicketDialogs";

function wrap(ui: JSX.Element) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  mocks.api.mockReset();
});

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});

describe("EstimateTicketDialogs and status automation guard", () => {
  it("renders picker candidates, disables occupied rows with Has EST-…, and selects available tickets", async () => {
    const onSelect = vi.fn();
    mocks.api.mockResolvedValue({
      json: async () => [
        {
          id: "t-open", shortId: "t-open00", title: "Landscape Install", typeId: "tp",
          typeKey: "project", typeName: "Project", statusId: "s1", statusKey: "open",
          statusName: "Open", createdAt: "2026-12-08T12:00:00Z", existingEstimate: null,
        },
        {
          id: "t-busy", shortId: "t-busy00", title: "Already Quoted", typeId: "tp",
          typeKey: "project", typeName: "Project", statusId: "s1", statusKey: "open",
          statusName: "Open", createdAt: "2026-12-07T12:00:00Z",
          existingEstimate: { id: "e-other", estimateNumber: "EST-2026-0005" },
        },
      ],
    });
    wrap(
      <TicketLinkDialog
        open
        onOpenChange={() => {}}
        estimateId="e-1"
        companyId="c-1"
        customerName="Hunters Ridge"
        currentTicketId={null}
        busy={false}
        error={null}
        onSelect={onSelect}
      />,
    );
    const openBtn = await screen.findByTestId("candidate-ticket-t-open");
    const busyBtn = screen.getByTestId("candidate-ticket-t-busy") as HTMLButtonElement;
    expect(busyBtn.disabled).toBe(true);
    expect(screen.getByTestId("badge-has-estimate-t-busy").textContent).toContain("Has EST-2026-0005");
    fireEvent.click(openBtn);
    expect(onSelect).toHaveBeenCalledWith("t-open");
  });

  it("renders empty state in English and Spanish", async () => {
    mocks.api.mockResolvedValue({ json: async () => [] });
    const { rerender } = wrap(
      <TicketLinkDialog
        open
        onOpenChange={() => {}}
        estimateId="e-1"
        companyId="c-1"
        customerName="Hunters Ridge"
        currentTicketId={null}
        busy={false}
        error={null}
        onSelect={() => {}}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("text-no-ticket-candidates").textContent).toBe("No open tickets for Hunters Ridge"));

    await i18n.changeLanguage("es");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    rerender(
      <QueryClientProvider client={qc}>
        <TicketLinkDialog
          open
          onOpenChange={() => {}}
          estimateId="e-1"
          companyId="c-1"
          customerName="Hunters Ridge"
          currentTicketId={null}
          busy={false}
          error={null}
          onSelect={() => {}}
        />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("text-no-ticket-candidates").textContent).toBe("No hay tickets abiertos para Hunters Ridge"));
  });

  it("renders unlink confirmation dialog with exact copy", () => {
    const onConfirm = vi.fn();
    wrap(<UnlinkTicketDialog open onOpenChange={() => {}} busy={false} error={null} onConfirm={onConfirm} />);
    expect(screen.getByText("The estimate stays; the ticket will no longer show it.")).toBeTruthy();
    fireEvent.click(screen.getByTestId("button-confirm-unlink"));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("renders work-location conflict dialog with both choices", () => {
    const onUseTicket = vi.fn();
    const onKeepEstimate = vi.fn();
    wrap(
      <WorkLocationConflictDialog
        conflict={{
          estimate: { label: "North Gate", details: null, text: "North Gate" },
          ticket: { label: "South Gate", details: null, text: "South Gate" },
        }}
        busy={false}
        onUseTicket={onUseTicket}
        onKeepEstimate={onKeepEstimate}
      />,
    );
    expect(screen.getByTestId("text-conflict-ticket-location").textContent).toBe("South Gate");
    expect(screen.getByTestId("text-conflict-estimate-location").textContent).toBe("North Gate");
    fireEvent.click(screen.getByTestId("button-use-ticket-location"));
    expect(onUseTicket).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("button-keep-estimate-location"));
    expect(onKeepEstimate).toHaveBeenCalledTimes(1);
  });

  it("never runs status automation for non-estimate-request tickets", async () => {
    const req = vi.fn();
    const projectEstimate = {
      id: "e-proj",
      ticketId: "t-proj",
      voidedAt: null,
      versions: [{ id: "v1", versionNumber: 1, status: "sent" as const, sentAt: "2026-12-08T12:00:00Z", sentMethod: "email" as const }],
      display: {
        companyName: "Co", customerName: "Cust", customerAddress: "", createdByName: null,
        ticket: { id: "t-proj", title: "Project", shortId: "t-proj00", typeKey: "project", typeName: "Project", drivesStatus: false, status: null },
      },
    };
    expect(linkedTicketEvent(projectEstimate)).toBeNull();
    const res = await advanceLinkedTicket(projectEstimate, req);
    expect(res).toEqual({ moved: false, reason: null });
    expect(req).not.toHaveBeenCalled();
  });
});
