// @vitest-environment jsdom
import { Children, isValidElement, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CustomerMapLayer } from "@shared/schema";

/* ML2: shared map-layer upload dialog — explicit upload steps, checked storage PUT, one server-message toast. */
const fx = vi.hoisted(() => ({
  calls: [] as { method: string; url: string; body?: unknown }[],
  fail: {} as Record<string, { status: number; body: string }>,
  putStatus: 200,
  toast: vi.fn(),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string, o?: { name?: string }) => (o?.name ? `${k}:${o.name}` : k) }) }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1", activeRole: "office", accessRole: "office", activeCompanyId: "co1" } }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: fx.toast }) }));
vi.mock("@/lib/queryClient", async original => ({
  ...await original<typeof import("@/lib/queryClient")>(),
  apiRequest: async (method: string, url: string, body?: unknown) => {
    fx.calls.push({ method, url, body });
    const fail = fx.fail[`${method} ${url}`];
    if (fail) throw new Error(`${fail.status}: ${fail.body}`);
    if (url.endsWith("/upload-url")) return new Response(JSON.stringify({ uploadURL: "https://storage.test/put", objectPath: "/objects/map-layers/co1/c1/1_zone.kml" }));
    return new Response("{}");
  },
}));
vi.mock("@/components/ui/select", () => {
  const SelectTrigger = (_: { "data-testid"?: string; children?: ReactNode }) => null;
  const SelectContent = ({ children }: { children?: ReactNode }) => <>{children}</>;
  const SelectItem = ({ value, children }: { value: string; children?: ReactNode }) => <option value={value}>{typeof children === "string" ? children : value}</option>;
  const Select = ({ value, onValueChange, disabled, children }: { value: string; onValueChange(v: string): void; disabled?: boolean; children?: ReactNode }) => {
    const parts = Children.toArray(children).filter(isValidElement) as { type: unknown; props: Record<string, any> }[];
    const trigger = parts.find(p => p.type === SelectTrigger);
    return <select data-testid={trigger?.props["data-testid"]} value={value} disabled={disabled} onChange={e => onValueChange(e.target.value)}>
      <option value="" />{parts.filter(p => p.type === SelectContent) as ReactNode[]}
    </select>;
  };
  return { Select, SelectTrigger, SelectContent, SelectItem, SelectValue: () => null };
});
import MapLayerUploadDialog from "./MapLayerUploadDialog";

const layer = (o: Partial<CustomerMapLayer>): CustomerMapLayer => ({
  id: "l1", customerId: "c1", companyId: "co1", category: "community", layerType: "mowing", name: "Mowing Zones",
  kmlPath: "/objects/map-layers/co1/c1/old.kml", color: "#00FF00", isActive: "true", displayOrder: 0,
  createdAt: new Date(), updatedAt: new Date(), ...o,
} as CustomerMapLayer);

let onOpenChange: ReturnType<typeof vi.fn<(open: boolean) => void>>;
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fx.calls = []; fx.fail = {}; fx.putStatus = 200; fx.toast.mockReset();
  onOpenChange = vi.fn();
  fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    fx.calls.push({ method: String(init.method), url });
    return new Response(null, { status: fx.putStatus });
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const open = (layers: CustomerMapLayer[] = []) =>
  render(<MapLayerUploadDialog customerId="c1" layers={layers} open onOpenChange={onOpenChange} />);
const kml = () => new File(["<kml/>"], "zone.kml", { type: "" });
const chooseFile = (file = kml()) => fireEvent.change(screen.getByTestId("input-layer-file"), { target: { files: [file] } });
const pickType = (type: string) => fireEvent.change(screen.getByTestId("select-layer-type"), { target: { value: type } });
const upload = () => fireEvent.click(screen.getByTestId("button-upload-map-layer"));
const sequence = () => fx.calls.map(c => `${c.method} ${c.url}`);

describe("MapLayerUploadDialog", () => {
  it("creates a new layer: upload URL, then storage PUT, then POST — and only when Upload is clicked", async () => {
    open();
    pickType("mowing");
    expect(screen.getByTestId("color-00FF00").getAttribute("aria-pressed")).toBe("true");
    chooseFile();
    expect(fx.calls).toHaveLength(0);
    expect(screen.getByTestId("text-layer-file-name").textContent).toBe("zone.kml");
    upload();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(sequence()).toEqual([
      "POST /api/customers/c1/map-layers/upload-url", "PUT https://storage.test/put", "POST /api/customers/c1/map-layers",
    ]);
    expect(fx.calls[0].body).toEqual({ fileName: "zone.kml", contentType: "application/vnd.google-earth.kml+xml" });
    expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toEqual({ "Content-Type": "application/vnd.google-earth.kml+xml" });
    expect(fx.calls[2].body).toEqual({ name: "Mowing Zones", layerType: "mowing", category: "community", kmlPath: "/objects/map-layers/co1/c1/1_zone.kml", color: "#00FF00" });
    expect(fx.toast).toHaveBeenCalledTimes(1);
    expect(fx.toast).toHaveBeenCalledWith({ title: "propertyMaps.layerUploaded" });
  });

  it("replaces an existing type with PATCH and hides the color picker", async () => {
    open([layer({ name: "Front lawn" })]);
    pickType("mowing");
    expect(screen.getByTestId("text-map-layer-replaces").textContent).toBe("propertyMaps.replacesLayer:Front lawn");
    expect(screen.queryByTestId("color-00FF00")).toBeNull();
    chooseFile();
    upload();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(sequence()).toEqual([
      "POST /api/customers/c1/map-layers/upload-url", "PUT https://storage.test/put", "PATCH /api/customers/c1/map-layers/l1",
    ]);
    expect(fx.calls[2].body).toEqual({ kmlPath: "/objects/map-layers/co1/c1/1_zone.kml" });
  });

  it("matches custom layers by name case-insensitively", async () => {
    open([layer({ id: "cu", category: "custom", layerType: "custom", name: "Dog Park", color: "#1E90FF" })]);
    fireEvent.change(screen.getByTestId("select-layer-category"), { target: { value: "custom" } });
    fireEvent.change(screen.getByTestId("input-custom-layer-name"), { target: { value: "  dog park " } });
    expect(screen.getByTestId("text-map-layer-replaces")).toBeTruthy();
    chooseFile(); upload();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(sequence().at(-1)).toBe("PATCH /api/customers/c1/map-layers/cu");
  });

  it("stops after a failed storage PUT, keeps the form, and lets the same file be chosen again", async () => {
    fx.putStatus = 500;
    open();
    pickType("mowing");
    const file = kml();
    chooseFile(file);
    upload();
    await waitFor(() => expect(fx.toast).toHaveBeenCalledTimes(1));
    expect(fx.toast).toHaveBeenCalledWith({ title: "propertyMaps.fileUploadFailed", variant: "destructive" });
    expect(sequence()).toEqual(["POST /api/customers/c1/map-layers/upload-url", "PUT https://storage.test/put"]);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect((screen.getByTestId("select-layer-type") as HTMLSelectElement).value).toBe("mowing");
    expect(screen.getByTestId("text-layer-file-name").textContent).toBe("zone.kml");
    expect((screen.getByTestId("input-layer-file") as HTMLInputElement).value).toBe("");
    await waitFor(() => expect((screen.getByTestId("button-upload-map-layer") as HTMLButtonElement).disabled).toBe(false));

    fx.putStatus = 200;
    chooseFile(file);
    upload();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(sequence().at(-1)).toBe("POST /api/customers/c1/map-layers");
  });

  it("shows the server's message once when the create is rejected", async () => {
    fx.fail["POST /api/customers/c1/map-layers"] = { status: 409, body: JSON.stringify({ code: "MAP_LAYER_COLOR_IN_USE", message: "Lime is already used by Front lawn. Pick another color." }) };
    open();
    pickType("mowing");
    chooseFile(); upload();
    await waitFor(() => expect(fx.toast).toHaveBeenCalled());
    await new Promise(r => setTimeout(r, 20));
    expect(fx.toast).toHaveBeenCalledTimes(1);
    expect(fx.toast).toHaveBeenCalledWith({ title: "Lime is already used by Front lawn. Pick another color.", variant: "destructive" });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("falls back to the generic message when the error body has no message", async () => {
    fx.fail["POST /api/customers/c1/map-layers/upload-url"] = { status: 500, body: "Internal Server Error" };
    open();
    pickType("mowing");
    chooseFile(); upload();
    await waitFor(() => expect(fx.toast).toHaveBeenCalledWith({ title: "propertyMaps.layerCreateFailed", variant: "destructive" }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("leaves no color selected when the type's catalog color is taken, so Upload stays disabled", () => {
    open([layer({ id: "x", category: "custom", layerType: "custom", name: "Dog Park", color: "#00ff00" })]);
    pickType("mowing");
    chooseFile();
    expect(screen.queryByTestId("text-map-layer-replaces")).toBeNull();
    const lime = screen.getByTestId("color-00FF00") as HTMLButtonElement;
    expect(lime.disabled).toBe(true);
    expect(screen.queryAllByRole("button", { pressed: true })).toHaveLength(0);
    expect(screen.getByTestId("text-pick-color")).toBeTruthy();
    expect((screen.getByTestId("button-upload-map-layer") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("color-1E90FF"));
    expect((screen.getByTestId("button-upload-map-layer") as HTMLButtonElement).disabled).toBe(false);
  });
});
