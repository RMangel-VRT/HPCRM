// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => o ? `${k}|${JSON.stringify(o)}` : k }) }));
vi.mock("@/components/LayerMapViewer", () => ({ default: (p: any) => <div data-testid="layer-map-viewer" data-categories={(p.initialCategories ?? []).join(",")} /> }));

import { SnowMapButtons } from "./SnowMapButtons";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";

const doc = (id: string, createdAt: string, mimeType = "application/pdf", fileType = "pdf") => ({
  id, customerId: "c1", companyId: "co", name: `File ${id}`, category: "snow_map", note: null, mimeType, fileType, fileSize: 10,
  uploadedByName: null, createdAt, updatedAt: createdAt, openUrl: `/open/${id}`, downloadUrl: `/download/${id}`,
}) as any;
const base = { id: "c1", name: "Legends", hasSnowMap: false, settings: { mapRequestedOn: null as string | null }, snowMapDocuments: [] as any[] };

function mount(property: any, canEdit = true) {
  const loc = memoryLocation({ path: "/dashboard/snow/plan", record: true });
  const parent = vi.fn();
  render(<Router hook={loc.hook} searchHook={loc.searchHook}><div onClick={parent} onPointerDown={parent}><SnowMapButtons property={property} canEdit={canEdit} /></div></Router>);
  return { loc, parent };
}
beforeEach(() => vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("SnowMapButtons", () => {
  it("has layers: opens the full-screen snow-only viewer with accessible names", () => {
    const { parent } = mount({ ...base, hasSnowMap: true });
    const btn = screen.getByRole("button", { name: /snow.maps.mapLabel.*Legends/ });
    expect(screen.getByRole("button", { name: /snow.maps.pdfLabel.*Legends/ })).toBeTruthy();
    fireEvent.pointerDown(btn);
    fireEvent.click(btn);
    expect(parent).not.toHaveBeenCalled();
    expect(screen.getByTestId("layer-map-viewer").getAttribute("data-categories")).toBe("snow");
    fireEvent.click(screen.getByTestId("button-snow-map-close"));
    expect(parent).not.toHaveBeenCalled();
  });

  it("missing for an editor: amber controls navigate to Maps and filtered Documents", () => {
    const { loc } = mount(base);
    const map = screen.getByTestId("button-snow-map-c1");
    expect(map.className).toContain("est-warn");
    fireEvent.click(map);
    expect(loc.history.at(-1)).toBe("/dashboard/maps?customerId=c1&tab=edit");
    fireEvent.click(screen.getByTestId("button-snow-pdf-c1"));
    expect(loc.history.at(-1)).toBe("/dashboard/customers/c1?tab=documents&filter=snow_map");
  });

  it("missing read-only: disabled with discoverable tooltip wrappers", () => {
    mount(base, false);
    expect((screen.getByTestId("button-snow-map-c1") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("button-snow-pdf-c1") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByLabelText("snow.maps.noLayers")).toBeTruthy();
    expect(screen.getByLabelText("snow.maps.noPdfs")).toBeTruthy();
  });

  it("requested: missing tooltips use the requested date wording", () => {
    mount({ ...base, settings: { mapRequestedOn: "2026-11-10" } }, false);
    expect(screen.getAllByLabelText(/snow.plan.requestedOn.*11\/10/)).toHaveLength(2);
  });

  it("one PDF opens synchronously in a new tab; other types open the download", () => {
    const open = vi.fn(); vi.stubGlobal("open", open);
    mount({ ...base, snowMapDocuments: [doc("a", "2026-10-01T00:00:00Z")] });
    fireEvent.click(screen.getByTestId("button-snow-pdf-c1"));
    expect(open).toHaveBeenCalledWith("/open/a", "_blank", "noopener");
    cleanup();
    mount({ ...base, snowMapDocuments: [doc("x", "2026-10-01T00:00:00Z", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx")] });
    fireEvent.click(screen.getByTestId("button-snow-pdf-c1"));
    expect(open).toHaveBeenLastCalledWith("/download/x", "_blank", "noopener");
  });

  it("one image opens the document lightbox", () => {
    mount({ ...base, snowMapDocuments: [doc("i", "2026-10-01T00:00:00Z", "image/png", "png")] });
    fireEvent.click(screen.getByTestId("button-snow-pdf-c1"));
    expect(screen.getByTestId("text-lightbox-name").textContent).toBe("File i");
  });

  it("two or more files open a newest-first list", () => {
    const open = vi.fn(); vi.stubGlobal("open", open);
    const { parent } = mount({ ...base, snowMapDocuments: [doc("old", "2026-09-01T00:00:00Z"), doc("new", "2026-11-01T00:00:00Z")] });
    expect(screen.getByTestId("count-snow-pdf-c1").textContent).toBe("2");
    fireEvent.click(screen.getByTestId("button-snow-pdf-c1"));
    const items = screen.getAllByTestId(/button-snow-pdf-file-/);
    expect(items.map(i => i.getAttribute("data-testid"))).toEqual(["button-snow-pdf-file-new", "button-snow-pdf-file-old"]);
    fireEvent.click(items[1]);
    expect(open).toHaveBeenCalledWith("/open/old", "_blank", "noopener");
    expect(parent).not.toHaveBeenCalled();
  });

  it("inside a Radix Sheet: Close and Escape dismiss only the viewer and restore focus to the Map button", async () => {
    const loc = memoryLocation({ path: "/" });
    const sheetClose = vi.fn();
    render(<Router hook={loc.hook} searchHook={loc.searchHook}>
      <Sheet open onOpenChange={o => { if (!o) sheetClose(); }}><SheetContent><SheetTitle>Drawer</SheetTitle><SheetDescription>d</SheetDescription>
        <SnowMapButtons property={{ ...base, hasSnowMap: true }} canEdit />
      </SheetContent></Sheet>
    </Router>);
    const btn = screen.getByTestId("button-snow-map-c1");
    btn.focus();
    fireEvent.click(btn);
    const dialog = await screen.findByTestId("snow-map-viewer");
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.click(screen.getByTestId("button-snow-map-close"));
    await waitFor(() => expect(screen.queryByTestId("snow-map-viewer")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(btn));
    fireEvent.click(btn);
    await screen.findByTestId("snow-map-viewer");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("snow-map-viewer")).toBeNull());
    expect(sheetClose).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(btn));
  });
});
