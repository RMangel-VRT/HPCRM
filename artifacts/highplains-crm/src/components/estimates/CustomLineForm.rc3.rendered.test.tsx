// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import i18n from "@/i18n";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { CustomForm } from "@/components/estimates/CustomLineForm";
import { EstimateSectionCard } from "@/components/estimates/EstimateSectionCard";
import { EstimateReviewRail } from "@/components/estimates/EstimateReviewRail";
import { POSTING_KEYS, POSTING_KEY_META } from "@shared/estimateSetup";
import type { EstimateDetailDto, EstimateSectionDto } from "@/lib/estimateBuilder";

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { id: "u1", activeCompanyId: "c1", activeRole: "admin", name: "Admin User" },
  }),
}));

type GridOverride = Partial<Record<string, { isActive?: boolean; qboItemName?: string | null }>>;

function buildGridResponse(overrides: GridOverride = {}) {
  return {
    items: POSTING_KEYS.map((key) => {
      const meta = POSTING_KEY_META[key];
      const ov = overrides[key] ?? {};
      return {
        key,
        trade: meta.trade,
        type: meta.type,
        label: meta.label,
        isActive: ov.isActive ?? meta.defaultActive,
        qboItemName: ov.qboItemName ?? null,
      };
    }),
  };
}

function mockFetch(gridOverrides: GridOverride = {}, serviceCategories: unknown[] = []) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/api/revenue-grid")) {
      return new Response(JSON.stringify(buildGridResponse(gridOverrides)), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/api/estimate-settings/service-categories")) {
      return new Response(JSON.stringify(serviceCategories), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
}

function wrap(ui: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={qc}>{ui}</QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("RC3 CustomLineForm, prefix filtering, and QBO item name preview", () => {
  it("requires selection, disables Add line until chosen, and renders Trade · Type → QBO item preview", async () => {
    mockFetch({
      landscape_materials: { isActive: true, qboItemName: "Landscape Materials QBO" },
      plants: { isActive: true, qboItemName: "Landscape Materials QBO" },
      irrigation_materials: { isActive: true, qboItemName: null },
    });
    const onSubmit = vi.fn().mockResolvedValue(true);

    wrap(
      <Dialog open>
        <DialogContent>
          <CustomForm sectionId="s1" companyId="c1" onClose={() => {}} onSubmit={onSubmit} />
        </DialogContent>
      </Dialog>,
    );

    await waitFor(() => expect(screen.getByTestId("chip-custom-category-hardscape")).toBeTruthy());

    // No default selection; Add line stays disabled
    expect((screen.getByTestId("button-free-add") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("text-custom-posts-to").textContent).toContain("Pick a category");

    // Linked cell shows Trade · Type → QBO item name
    fireEvent.click(screen.getByTestId("chip-custom-category-hardscape"));
    expect((screen.getByTestId("button-free-add") as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId("text-custom-posts-to").textContent).toContain("Landscape · Materials → Landscape Materials QBO");

    // Unlinked cell shows Trade · Type → Not linked
    fireEvent.click(screen.getByTestId("chip-custom-category-irrigation_parts"));
    expect(screen.getByTestId("text-custom-posts-to").textContent).toContain("Irrigation · Materials → Not linked");
  });

  it("gates Equipment chip on landscape_equipment active status and shows no-catalog notice on chips without targets", async () => {
    mockFetch({
      landscape_equipment: { isActive: true, qboItemName: "Landscape Equip QBO" },
      maintenance_materials: { isActive: true, qboItemName: "Maint Mat QBO" },
    });
    const onSubmit = vi.fn().mockResolvedValue(true);

    wrap(
      <Dialog open>
        <DialogContent>
          <CustomForm sectionId="s1" companyId="c1" onClose={() => {}} onSubmit={onSubmit} />
        </DialogContent>
      </Dialog>,
    );

    await waitFor(() => expect(screen.getByTestId("chip-custom-category-maintenance_materials")).toBeTruthy());

    // Chip without catalog save target disables save checkbox with notice
    fireEvent.click(screen.getByTestId("chip-custom-category-maintenance_materials"));
    expect((screen.getByTestId("checkbox-save-catalog") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByTestId("text-save-reason").textContent).toContain("cannot be saved to a catalog");

    // Equipment chip posts landscape_equipment when active
    fireEvent.click(screen.getByTestId("chip-custom-category-equipment"));
    expect(screen.getByTestId("text-custom-posts-to").textContent).toContain("Landscape · Equipment → Landscape Equip QBO");
    fireEvent.change(screen.getByTestId("input-free-name"), { target: { value: "Skid steer rental" } });
    fireEvent.change(screen.getByTestId("input-free-rate"), { target: { value: "250" } });
    fireEvent.click(screen.getByTestId("button-free-add"));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ umbrellaKey: "landscape_equipment" });
  });

  it("applies prefix filtering on SN invoices so only active snow/fee/contract chips appear", async () => {
    mockFetch({
      snow_services: { isActive: true, qboItemName: "Snow Services QBO" },
      snow_materials: { isActive: true, qboItemName: "Snow Materials QBO" },
      snow_equipment: { isActive: false },
      snow_contract: { isActive: true, qboItemName: "Snow Contract QBO" },
      fees_surcharges: { isActive: true, qboItemName: "Fees QBO" },
    });

    wrap(
      <Dialog open>
        <DialogContent>
          <CustomForm
            sectionId="s1"
            companyId="c1"
            allowedUmbrellas={["fees_surcharges"]}
            extraCategories={["snow_services", "snow_materials", "snow_equipment", "snow_contract"]}
            onClose={() => {}}
            onSubmit={vi.fn().mockResolvedValue(true)}
          />
        </DialogContent>
      </Dialog>,
    );

    await waitFor(() => expect(screen.getByTestId("chip-custom-category-invoice-snow_materials")).toBeTruthy());
    expect(screen.getByTestId("chip-custom-category-invoice-snow_services")).toBeTruthy();
    expect(screen.getByTestId("chip-custom-category-invoice-snow_contract")).toBeTruthy();
    expect(screen.getByTestId("chip-custom-category-fees")).toBeTruthy();
    // Inactive snow_equipment is hidden, and non-SN landscape chips are filtered out
    expect(screen.queryByTestId("chip-custom-category-invoice-snow_equipment")).toBeNull();
    expect(screen.queryByTestId("chip-custom-category-plants")).toBeNull();
    expect(screen.queryByTestId("chip-custom-category-hardscape")).toBeNull();
  });
});

describe("RC3 line trade chips, section QBO tags, and EstimateReviewRail grid order", () => {
  it("renders trade chips under line names and dashed QuickBooks destination tags in section headers", async () => {
    mockFetch({
      landscape_materials: { isActive: true, qboItemName: "Landscape Materials QBO" },
      irrigation_labor: { isActive: true, qboItemName: null },
    });

    const section: EstimateSectionDto = {
      id: "sec1",
      name: "Front Yard",
      sortOrder: 0,
      lines: [
        {
          id: "l1",
          sectionId: "sec1",
          lineType: "hardscape",
          name: "Flagstone",
          detail: null,
          unit: "SF",
          quantity: "100",
          unitPriceCents: 1200,
          extendedCents: 120000,
          unitCostCents: 600,
          umbrellaKey: "landscape_materials",
          priceSource: "catalog",
          includeInPalette: false,
          sortOrder: 0,
          plantId: null,
          hardscapeCatalogItemId: null,
          irrigoProItemId: null,
          quickItemId: null,
          rateKey: null,
          termId: null,
          rateSource: null,
          resolvedRateCents: null,
          paletteTypeLabel: null,
        } as unknown as EstimateSectionDto["lines"][number],
        {
          id: "l2",
          sectionId: "sec1",
          lineType: "labor",
          name: "Valve install",
          detail: null,
          unit: "HR",
          quantity: "2",
          unitPriceCents: 9500,
          extendedCents: 19000,
          unitCostCents: null,
          umbrellaKey: "irrigation_labor",
          priceSource: "rate_card",
          includeInPalette: false,
          sortOrder: 1,
          plantId: null,
          hardscapeCatalogItemId: null,
          irrigoProItemId: null,
          quickItemId: null,
          rateKey: null,
          termId: null,
          rateSource: null,
          resolvedRateCents: null,
          paletteTypeLabel: null,
        } as unknown as EstimateSectionDto["lines"][number],
      ],
    };

    wrap(
      <EstimateSectionCard
        section={section}
        sections={[section]}
        subtotal={139000}
        editable={false}
        companyId="c1"
        lang="en"
        vBase="/api/estimates/e1/versions/v1"
        run={vi.fn().mockResolvedValue(true)}
        invalid={vi.fn()}
        onOpenPicker={vi.fn()}
        onAddCustom={vi.fn()}
        onAddCatalog={vi.fn().mockResolvedValue(true)}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("section-qbo-tags-sec1")).toBeTruthy());
    const tags = screen.getByTestId("section-qbo-tags-sec1").textContent ?? "";
    expect(tags).toContain("QuickBooks → Landscape Materials QBO");
    expect(tags).toContain("QuickBooks → Not linked");

    expect(screen.getByTestId("line-trade-l1").textContent).toContain("Landscape");
    expect(screen.getByTestId("line-trade-l1").textContent).toContain("Materials");
    expect(screen.getByTestId("line-trade-l2").textContent).toContain("Irrigation");
    expect(screen.getByTestId("line-trade-l2").textContent).toContain("Labor");
  });

  it("renders EstimateReviewRail umbrella buckets in trade × type grid order with trade chips", () => {
    const estimate = {
      id: "e1",
      estimateNumber: "EST-1",
      title: "Test Estimate",
      voidedAt: null,
      versions: [],
      display: {
        companyName: "Test Co",
        customerName: "Acme",
        customerAddress: "123 Main",
        createdByName: "Admin",
        ticket: null,
      },
      version: {
        id: "v1",
        versionNumber: 1,
        status: "draft",
        sections: [],
        laborDiscountKind: null,
        laborDiscountValue: null,
        laborDiscountLabel: null,
        totalDiscountKind: null,
        totalDiscountValue: null,
        totalDiscountLabel: null,
        totals: {
          subtotalCents: 30000,
          laborDiscountCents: 0,
          totalDiscountCents: 0,
          totalCents: 30000,
          knownCostCents: 0,
          pricedCostCents: 0,
          marginCents: null,
          marginPercent: null,
          missingPriceCount: 0,
          byUmbrella: {
            fees_surcharges: 5000,
            irrigation_labor: 10000,
            landscape_labor: 15000,
          },
          byUmbrellaNet: {
            fees_surcharges: 5000,
            irrigation_labor: 10000,
            landscape_labor: 15000,
          },
        },
      },
    } as unknown as EstimateDetailDto;

    wrap(<EstimateReviewRail data={estimate} lang="en" isCurrent editable={false} busy={false} />);

    const items = screen.getAllByTestId(/^row-umbrella-/);
    // Grid order: landscape (landscape_labor) -> irrigation (irrigation_labor) -> fees (fees_surcharges)
    expect(items.map((el) => el.getAttribute("data-testid"))).toEqual([
      "row-umbrella-landscape_labor",
      "row-umbrella-irrigation_labor",
      "row-umbrella-fees_surcharges",
    ]);
    expect(items[0].textContent).toContain("Landscape");
    expect(items[0].textContent).toContain("Labor");
    expect(items[2].textContent).toContain("Fees");
    expect(items[2].textContent).toContain("Fee");
  });
});

describe("AI1 All-in price chip", () => {
  const show = () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    wrap(
      <Dialog open>
        <DialogContent>
          <CustomForm sectionId="s1" companyId="c1" onClose={() => {}} onSubmit={onSubmit} />
        </DialogContent>
      </Dialog>,
    );
    return onSubmit;
  };

  it("is hidden while the key is inactive", async () => {
    mockFetch({ landscape_equipment: { isActive: true } });
    show();
    await screen.findByTestId("chip-custom-category-landscape_labor");
    expect(screen.queryByTestId("chip-custom-category-landscape_all_in")).toBeNull();
  });

  it("shows once active, explains the rule, has no catalog target and posts the key", async () => {
    mockFetch({ landscape_all_in: { isActive: true, qboItemName: "Landscape Projects" } });
    const onSubmit = show();
    const chip = await screen.findByTestId("chip-custom-category-landscape_all_in");
    expect(chip.textContent).toContain("All-in price");
    expect(screen.queryByTestId("text-custom-all-in-hint")).toBeNull();
    fireEvent.click(chip);
    expect(screen.getByTestId("text-custom-all-in-hint").textContent).toBe("Use when the customer is quoted one price for the whole job.");
    expect(screen.getByTestId("text-custom-posts-to").textContent).toContain("Landscape · All-in → Landscape Projects");
    expect((screen.getByTestId("checkbox-save-catalog") as HTMLInputElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId("input-free-name"), { target: { value: "Coloradoscape conversion" } });
    fireEvent.change(screen.getByTestId("input-free-rate"), { target: { value: "7.59" } });
    fireEvent.click(screen.getByTestId("button-free-add"));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ lineType: "custom", umbrellaKey: "landscape_all_in" });
  });
});
