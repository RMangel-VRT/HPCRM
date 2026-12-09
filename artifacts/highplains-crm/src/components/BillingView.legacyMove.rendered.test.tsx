// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { I18nextProvider } from "react-i18next";
import i18n from "@/i18n";
import { queryClient } from "@/lib/queryClient";
import BillingView from "./BillingView";

const fetchMock = vi.fn();

beforeEach(() => {
  queryClient.clear();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("TJ4 — BillingView Move to Invoice Center action", () => {
  it("moves a parent-linked legacy Invoice ticket and navigates to the parent job ticket", async () => {
    const loc = memoryLocation({ path: "/dashboard/invoicing", record: true });

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/pending-invoices")) {
        return jsonResponse([
          {
            id: "legacy-1",
            kind: "invoice",
            title: "Invoice: Sprinkler repair",
            customer: { id: "c1", name: "Maple Ridge HOA" },
            sourceTicket: { id: "parent-1", title: "Sprinkler repair", typeKey: "task", typeName: "Task" },
            workCompletedDate: "2026-10-10T12:00:00Z",
            invoiceCategory: "general_maintenance",
            ageDays: 4,
          },
        ]);
      }
      if (url === "/api/ticket-types") {
        return jsonResponse([{ id: "type-inv", typeKey: "invoice", name: "Invoice" }]);
      }
      if (url === "/api/ticket-type-statuses") {
        return jsonResponse([{ id: "st-inv", ticketTypeId: "type-inv", statusKey: "invoiced", isFinal: "true" }]);
      }
      if (url === "/api/tickets/legacy-1/move-to-invoice-center" && init?.method === "POST") {
        return jsonResponse({
          invoice: { id: "inv-pr-1", number: "PR-1055", status: "draft", revisions: [] },
          invoiceNumber: "PR-1055",
          legacyTicketId: "legacy-1",
          parentTicketId: "parent-1",
        });
      }
      return jsonResponse({});
    });

    render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <Router hook={loc.hook}>
            <BillingView
              legacyInvoicesOnly
              role="office"
              companyId="co-1"
              userId="u-1"
              users={new Map()}
            />
          </Router>
        </I18nextProvider>
      </QueryClientProvider>,
    );

    const moveBtn = await screen.findByTestId("button-move-to-invoice-center-legacy-1");
    expect(screen.getByTestId("button-mark-invoiced-legacy-1")).toBeTruthy();

    fireEvent.click(moveBtn);

    await waitFor(() => {
      expect(loc.history[loc.history.length - 1]).toBe("/dashboard/tickets/parent-1?fromTicketsList=1");
    });

    const moveCall = fetchMock.mock.calls.find(([u]) => String(u) === "/api/tickets/legacy-1/move-to-invoice-center");
    expect(moveCall).toBeTruthy();
    const headers = new Headers(moveCall?.[1]?.headers);
    expect(headers.get("X-Company-Id")).toBe("co-1");
  });

  it("moves a standalone legacy Invoice ticket and navigates to the new draft in Invoice Center", async () => {
    const loc = memoryLocation({ path: "/dashboard/invoicing", record: true });

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/pending-invoices")) {
        return jsonResponse([
          {
            id: "legacy-standalone",
            kind: "invoice",
            title: "Standalone haul-off",
            customer: { id: "c1", name: "Maple Ridge HOA" },
            sourceTicket: null,
            workCompletedDate: null,
            invoiceCategory: "snow",
            ageDays: 2,
          },
        ]);
      }
      if (url === "/api/ticket-types") {
        return jsonResponse([{ id: "type-inv", typeKey: "invoice", name: "Invoice" }]);
      }
      if (url === "/api/ticket-type-statuses") {
        return jsonResponse([{ id: "st-inv", ticketTypeId: "type-inv", statusKey: "invoiced", isFinal: "true" }]);
      }
      if (url === "/api/tickets/legacy-standalone/move-to-invoice-center" && init?.method === "POST") {
        return jsonResponse({
          invoice: { id: "inv-pr-2", number: "PR-1056", status: "draft", revisions: [] },
          invoiceNumber: "PR-1056",
          legacyTicketId: "legacy-standalone",
          parentTicketId: null,
        });
      }
      return jsonResponse({});
    });

    render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <Router hook={loc.hook}>
            <BillingView
              legacyInvoicesOnly
              role="admin"
              companyId="co-1"
              userId="u-1"
              users={new Map()}
            />
          </Router>
        </I18nextProvider>
      </QueryClientProvider>,
    );

    const moveBtn = await screen.findByTestId("button-move-to-invoice-center-legacy-standalone");
    fireEvent.click(moveBtn);

    await waitFor(() => {
      expect(loc.history[loc.history.length - 1]).toBe("/dashboard/invoicing/invoices/inv-pr-2");
    });
  });
});
