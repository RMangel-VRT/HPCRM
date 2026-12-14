// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import i18n from "@/i18n";
import { queryClient } from "@/lib/queryClient";
import { StopWorkLanes } from "@/components/snow/StopWorkLanes";
import { StormReviewPanel } from "@/components/snow/StormReviewPanel";
import type { RunTeam, SnowBillingReview, SnowStormPhoto } from "@/lib/snowRun";

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

const COMPANY_ID = "co-sb5";
const EVENT_ID = "ev-sb5";

const teamsFixture: RunTeam[] = [
  {
    id: "__our_crew__",
    name: "Our crew",
    kind: "in_house",
    color: null,
    capabilities: ["plow"],
    stops: [
      {
        id: "stop-a",
        customerId: "cust-a",
        customerName: "Aspen Business Park",
        teamId: null,
        movedFromTeamId: null,
        status: "done",
        sortOrder: 0,
        methods: ["plow"],
        enteredByOffice: true,
        oneOff: false,
        iceMeltLbs: 150,
        arrivedAt: null,
        leftAt: null,
        suggestedHours: null,
        work: [{ method: "plow", people: 2, hours: 1.5 }],
      },
      {
        id: "stop-b",
        customerId: "cust-b",
        customerName: "Birch Medical Plaza",
        teamId: null,
        movedFromTeamId: null,
        status: "done",
        sortOrder: 1,
        methods: ["plow"],
        enteredByOffice: true,
        oneOff: false,
        iceMeltLbs: null,
        arrivedAt: null,
        leftAt: null,
        suggestedHours: null,
        work: [{ method: "plow", people: 1, hours: 1 }],
      },
    ],
  },
];

const reviewFixture: SnowBillingReview = {
  eventId: EVENT_ID,
  status: "locked",
  holiday: { isHoliday: false, name: null },
  accumulationCheck: { scope: "contracted_only", cents: 6500 },
  customers: [
    {
      customerId: "cust-a",
      customerName: "Aspen Business Park",
      billingKind: "time_and_materials",
      seasonLabel: "Winter 2026-27",
      termStatus: "active",
      teamSummary: "Our crew",
      stopId: "stop-a",
      billThisStorm: true,
      totalCents: 30000,
      lines: [
        {
          id: "line-a",
          customerId: "cust-a",
          customerName: "Aspen Business Park",
          stopId: "stop-a",
          lineKind: "work",
          description: "Plowing",
          quantity: 2,
          unit: "HR",
          unitPriceCents: 15000,
          amountCents: 30000,
          computedQty: 2,
          computedUnitPriceCents: 15000,
          edited: false,
          addedByOffice: false,
          included: true,
          flags: [],
          sortOrder: 0,
          invoiced: false,
          invoiceId: null,
          invoiceNumber: null,
        },
      ],
    },
    {
      customerId: "cust-b",
      customerName: "Birch Medical Plaza",
      billingKind: "time_and_materials",
      seasonLabel: "Winter 2026-27",
      termStatus: "active",
      teamSummary: "Our crew",
      stopId: "stop-b",
      billThisStorm: true,
      totalCents: 15000,
      lines: [
        {
          id: "line-b",
          customerId: "cust-b",
          customerName: "Birch Medical Plaza",
          stopId: "stop-b",
          lineKind: "work",
          description: "Plowing",
          quantity: 1,
          unit: "HR",
          unitPriceCents: 15000,
          amountCents: 15000,
          computedQty: 1,
          computedUnitPriceCents: 15000,
          edited: false,
          addedByOffice: false,
          included: true,
          flags: [],
          sortOrder: 1,
          invoiced: false,
          invoiceId: null,
          invoiceNumber: null,
        },
      ],
    },
  ],
  checks: [
    {
      id: "line-chk",
      customerId: "cust-chk",
      customerName: "Cedar Check Lot",
      stopId: null,
      lineKind: "accumulation_check",
      description: "Accumulation check",
      quantity: 1,
      unit: "EA",
      unitPriceCents: 6500,
      amountCents: 6500,
      computedQty: 1,
      computedUnitPriceCents: 6500,
      edited: false,
      addedByOffice: false,
      included: true,
      flags: [],
      sortOrder: 2,
      invoiced: false,
      invoiceId: null,
      invoiceNumber: null,
    },
  ],
  summary: {
    includedCustomersCount: 3,
    includedChecksCount: 1,
    totalChecksCount: 1,
    missingRateCount: 0,
    totalCents: 51500,
  },
};

const photoAFixture: SnowStormPhoto = {
  id: "photo-a",
  companyId: COMPANY_ID,
  snowEventId: EVENT_ID,
  customerId: "cust-a",
  mimeType: "image/jpeg",
  fileSize: 12345,
  originalFileName: "IMG_4821.HEIC",
  caption: "Snow measured on site, Dec 2, 6:12 AM",
  takenAt: "2026-12-02T13:12:00.000Z",
  uploadedById: "u1",
  createdAt: "2026-12-02T13:15:00.000Z",
  url: `/api/snow-events/${EVENT_ID}/photos/photo-a`,
  invoiceIssued: false,
};

function wrap(ui: React.ReactElement) {
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>{ui}</I18nextProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  queryClient.clear();
  vi.restoreAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("SB5 — Storm photo UI (Step 2 & Step 3)", () => {
  it("renders per-property drop zones (no capture attribute) on Step 2, supports drag-and-drop, shows HEIC → JPG, and stays editable on locked storms", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "POST" && url.includes("/photos/upload-url")) {
        return new Response(JSON.stringify({ uploadUrl: "https://upload.test/pending/1", uploadToken: "tok-1" }), { status: 200 });
      }
      if (method === "PUT" && url === "https://upload.test/pending/1") {
        return new Response(null, { status: 200 });
      }
      if (method === "POST" && url.endsWith("/photos")) {
        return new Response(JSON.stringify({ ...photoAFixture, id: "photo-b", customerId: "cust-b" }), { status: 201 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    // Locked storm: canEdit=false (work inputs disabled), canEditPhotos=true (photo still editable)
    wrap(
      <StopWorkLanes
        eventId={EVENT_ID}
        companyId={COMPANY_ID}
        teams={teamsFixture}
        allTeams={teamsFixture}
        canEdit={false}
        canEditPhotos={true}
        photos={[photoAFixture]}
        logMode
      />,
    );

    // cust-a shows thumbnail, caption, HEIC -> JPG filename, Replace & Remove
    expect(screen.getByTestId("stop-photo-cust-a-thumb")).toBeTruthy();
    expect(screen.getByTestId("stop-photo-cust-a-filename").textContent).toBe("IMG_4821.HEIC \u2192 JPG");
    expect(screen.getByTestId("stop-photo-cust-a-replace")).toBeTruthy();
    expect(screen.getByTestId("stop-photo-cust-a-remove")).toBeTruthy();

    // cust-b shows compact PhotoDropZone with NO capture attribute and single-file input
    const inputB = screen.getByTestId("stop-photo-cust-b-dropzone-input") as HTMLInputElement;
    expect(inputB.getAttribute("capture")).toBeNull();
    expect(inputB.multiple).toBe(false);
    expect(inputB.disabled).toBe(false);

    // Drag-and-drop upload on cust-b
    const file = new File(["fake-heic"], "IMG_9000.HEIC", { type: "image/heic" });
    fireEvent.drop(screen.getByTestId("stop-photo-cust-b-dropzone-button"), {
      dataTransfer: { files: [file] },
    });

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([u, init]) => String(u).endsWith("/photos") && init?.method === "POST")).toBe(true);
    });
  });

  it("renders read-only photo preview with Change link on serviced Review cards, quiet text when omitted, and compact drop target on check rows with no storm-wide slot", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify([]), { status: 200 }));
    const onBack = vi.fn();

    wrap(
      <StormReviewPanel
        eventId={EVENT_ID}
        companyId={COMPANY_ID}
        review={reviewFixture}
        isLoading={false}
        isError={false}
        canBill={true}
        photos={[photoAFixture]}
        onRetry={vi.fn()}
        onBack={onBack}
      />,
    );

    // Serviced cust-a: read-only preview + HEIC -> JPG + Change link back to Step 2
    expect(screen.getByTestId("summary-photo-preview-cust-a")).toBeTruthy();
    expect(screen.getByTestId("summary-photo-filename-cust-a").textContent).toBe("IMG_4821.HEIC \u2192 JPG");
    fireEvent.click(screen.getByTestId("button-change-storm-photo-cust-a"));
    expect(onBack).toHaveBeenCalledTimes(1);

    // Serviced cust-b (no photo): quiet secondary text, no warning badge
    const noPhotoB = screen.getByTestId("summary-no-photo-cust-b");
    expect(noPhotoB.textContent).toContain("No photo");
    expect(noPhotoB.textContent).toContain("optional");

    // Accumulation-check row cust-chk: inline PhotoDropZone with NO capture attribute
    const chkInput = screen.getByTestId("check-photo-cust-chk-dropzone-input") as HTMLInputElement;
    expect(chkInput.getAttribute("capture")).toBeNull();
    expect(chkInput.multiple).toBe(false);

    // No storm-wide photo slot anywhere
    expect(screen.queryByText(/storm-wide/i)).toBeNull();
  });
});
