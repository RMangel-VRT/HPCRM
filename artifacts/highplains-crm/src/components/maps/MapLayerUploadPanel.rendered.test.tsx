// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAP_LAYER_CATALOG, type CustomerMapLayer } from "@shared/schema";

/* ML4: card-based map layer upload panel — nothing is sent until Save; one PATCH of only the changed keys. */
const fx = vi.hoisted(() => ({
  calls: [] as { method: string; url: string; body?: unknown }[],
  fail: {} as Record<string, { status: number; body: string }>,
  list: [] as unknown[],
  putStatus: 200,
  putGate: null as Promise<void> | null,
  toast: vi.fn(),
  parse: vi.fn(),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string, o?: Record<string, unknown>) => (o ? `${k}:${Object.values(o).join("|")}` : k),
    i18n: { language: "en-US" },
  }),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1", activeRole: "office", accessRole: "office", activeCompanyId: "co1" } }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: fx.toast }) }));
vi.mock("@/lib/kmlFile", () => ({
  parseKmlOrKmzBuffer: fx.parse,
  countMapShapes: (fc: GeoJSON.FeatureCollection) => fc.features.filter(f => f.geometry != null).length,
}));
vi.mock("./MapLayerPreview", () => ({ default: (p: { color: string }) => <div data-testid="map-layer-preview" data-color={p.color} /> }));
vi.mock("@/lib/queryClient", async original => ({
  ...await original<typeof import("@/lib/queryClient")>(),
  apiRequest: async (method: string, url: string, body?: unknown) => {
    fx.calls.push({ method, url, body });
    const fail = fx.fail[`${method} ${url}`];
    if (fail) throw new Error(`${fail.status}: ${fail.body}`);
    if (url.endsWith("/upload-url")) return new Response(JSON.stringify({ uploadURL: "https://storage.test/put", objectPath: "/objects/map-layers/co1/c1/9_zone.kml" }));
    if (method === "GET") return new Response(JSON.stringify(fx.list));
    if (method === "POST") return new Response(JSON.stringify({ ...(body as object), id: "new1", customerId: "c1", companyId: "co1", updatedAt: "2026-12-18T12:00:00Z" }));
    if (method === "PATCH") return new Response(JSON.stringify({ ...layer({}), ...(body as object), id: url.split("/").pop(), updatedAt: "2026-12-18T12:00:00Z" }));
    return new Response("Deleted");
  },
}));
import MapLayerUploadPanel from "./MapLayerUploadPanel";

function layer(o: Partial<CustomerMapLayer>): CustomerMapLayer {
  return {
    id: "l1", customerId: "c1", companyId: "co1", category: "community", layerType: "mowing", name: "Mowing Zones",
    kmlPath: "/objects/map-layers/co1/c1/1700000000_old_mow.kml", color: "#00FF00", isActive: "true", displayOrder: 0,
    createdAt: new Date("2026-01-01"), updatedAt: "2026-03-04T12:00:00Z", ...o,
  } as CustomerMapLayer;
}
const fc = (n: number) => ({ type: "FeatureCollection", features: Array.from({ length: n }, () => ({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [0, 0] } })) });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fx.calls = []; fx.fail = {}; fx.list = []; fx.putStatus = 200; fx.putGate = null; fx.toast.mockReset();
  fx.parse.mockReset(); fx.parse.mockImplementation(async () => fc(14));
  fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    fx.calls.push({ method: String(init.method), url });
    if (fx.putGate) await fx.putGate;
    return new Response(null, { status: fx.putStatus });
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const mount = (layers: CustomerMapLayer[] = [layer({})]) =>
  render(<MapLayerUploadPanel customerId="c1" customerName="Aspen Ridge" layers={layers} />);
const kml = (name = "zone.kml", content = "<kml/>") => new File([content], name, { type: "" });
const choose = (...files: File[]) => fireEvent.change(screen.getByTestId("input-layer-file"), { target: { files } });
const drop = (el: HTMLElement, ...files: File[]) => fireEvent.drop(el, { dataTransfer: { files, types: ["Files"] } });
const save = () => fireEvent.click(screen.getByTestId("button-save-layer"));
const saveButton = () => screen.getByTestId("button-save-layer") as HTMLButtonElement;
const sequence = () => fx.calls.map(c => `${c.method} ${c.url}`);
const base = "/api/customers/c1/map-layers";
const ready = () => screen.findByTestId("staged-file-ready");

describe("MapLayerUploadPanel — cards", () => {
  it("renders a card per catalog type; existing layers are Uploaded with Edit, missing ones Not uploaded with Upload", () => {
    mount([layer({}), layer({ id: "cu", category: "custom", layerType: "custom", name: "Dog Park", color: "#1E90FF" })]);
    for (const entry of MAP_LAYER_CATALOG) expect(screen.getByTestId(`layer-card-${entry.type}`)).toBeTruthy();
    const uploaded = screen.getByTestId("layer-card-mowing");
    expect(uploaded.getAttribute("data-state")).toBe("uploaded");
    expect(uploaded.className).toContain("border-solid");
    expect(within(uploaded).getByTestId("dot-filled")).toBeTruthy();
    expect(within(uploaded).getByTestId("button-edit-layer-l1")).toBeTruthy();
    expect(uploaded.textContent).toContain("propertyMaps.uploadedUpdated");
    const missing = screen.getByTestId("layer-card-native_grass");
    expect(missing.getAttribute("data-state")).toBe("missing");
    expect(missing.className).toContain("bg-muted");
    expect(missing.className).toContain("border-dashed");
    expect(within(missing).getByTestId("dot-hollow")).toBeTruthy();
    expect(within(missing).getByTestId("button-upload-layer-native_grass")).toBeTruthy();
    expect(missing.textContent).toContain("propertyMaps.notUploaded");
    expect(screen.getByTestId("layer-card-custom-cu")).toBeTruthy();
    expect(screen.getByTestId("button-add-custom-layer")).toBeTruthy();
    expect(screen.getByTestId("text-layer-count-community").textContent).toBe("propertyMaps.uploadedCount:1|4");
    expect(screen.getByTestId("text-layer-count-custom").textContent).toBe("propertyMaps.addedCount:1");
    expect(screen.getByTestId("map-layer-help")).toBeTruthy();
  });

  it("the same button toggles the editor; one editor at a time", () => {
    mount();
    fireEvent.click(screen.getByTestId("button-upload-layer-native_grass"));
    expect(screen.getByTestId("text-layer-editor-title").textContent).toBe("propertyMaps.editorUpload:Native Grass Areas");
    fireEvent.click(screen.getByTestId("button-edit-layer-l1"));
    expect(screen.getAllByTestId("map-layer-editor")).toHaveLength(1);
    expect(screen.getByTestId("text-layer-editor-title").textContent).toBe("propertyMaps.editorEdit:Mowing Zones");
    fireEvent.click(screen.getByTestId("button-edit-layer-l1"));
    expect(screen.queryByTestId("map-layer-editor")).toBeNull();
  });

  it("dropping a file on a card opens its editor with the file staged, and sends nothing", async () => {
    mount();
    drop(screen.getByTestId("layer-card-mowing"), kml());
    expect(screen.getByTestId("text-layer-editor-title").textContent).toBe("propertyMaps.editorEdit:Mowing Zones");
    await ready();
    expect(screen.getByTestId("text-shapes-found").textContent).toBe("propertyMaps.shapesFound:14");
    expect((await screen.findByTestId("map-layer-preview")).getAttribute("data-color")).toBe("#00FF00");
    expect(screen.getByTestId("text-will-replace")).toBeTruthy();
    expect(fx.calls).toHaveLength(0);
  });
});

describe("MapLayerUploadPanel — save", () => {
  it("Save layer on a new standard layer: upload-url → PUT → POST with the catalog color, only on Save", async () => {
    mount();
    fireEvent.click(screen.getByTestId("button-upload-layer-native_grass"));
    expect(saveButton().disabled).toBe(true);
    expect((screen.getByTestId("input-layer-name") as HTMLInputElement).value).toBe("Native Grass Areas");
    expect(screen.queryByTestId("color-ADFF2F")).toBeNull();
    expect(screen.getByTestId("text-standard-color")).toBeTruthy();
    choose(kml());
    await ready();
    expect(fx.calls).toHaveLength(0);
    expect(saveButton().disabled).toBe(false);
    save();
    await screen.findByTestId("text-layer-saved");
    expect(sequence()).toEqual([`POST ${base}/upload-url`, "PUT https://storage.test/put", `POST ${base}`]);
    expect(fx.calls[0].body).toEqual({ fileName: "zone.kml", contentType: "application/vnd.google-earth.kml+xml" });
    expect(fx.calls[2].body).toEqual({ name: "Native Grass Areas", layerType: "native_grass", category: "community",
      kmlPath: "/objects/map-layers/co1/c1/9_zone.kml", color: "#ADFF2F" });
    expect(screen.getByTestId("text-layer-saved").textContent).toBe("propertyMaps.savedNew:Native Grass Areas|14");
    expect(screen.getByTestId("layer-card-native_grass").getAttribute("data-state")).toBe("uploaded");
    expect(screen.getByTestId("text-layer-editor-title").textContent).toBe("propertyMaps.editorEdit:Native Grass Areas");
    expect(screen.queryByTestId("staged-file-ready")).toBeNull();
    expect(fx.toast).not.toHaveBeenCalled();
  });

  it("Save changes with only a new name sends one PATCH { name }", async () => {
    mount();
    fireEvent.click(screen.getByTestId("button-edit-layer-l1"));
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByTestId("button-cancel-layer-edit").textContent).toBe("common.close");
    expect(screen.getByTestId("button-download-layer-l1").getAttribute("href")).toBe("/objects/map-layers/co1/c1/1700000000_old_mow.kml");
    expect(screen.getByTestId("current-layer-file").textContent).toContain("old_mow.kml");
    fireEvent.change(screen.getByTestId("input-layer-name"), { target: { value: "Front lawn" } });
    expect(screen.getByTestId("button-cancel-layer-edit").textContent).toBe("common.cancel");
    save();
    await screen.findByTestId("text-layer-saved");
    expect(sequence()).toEqual([`PATCH ${base}/l1`]);
    expect(fx.calls[0].body).toEqual({ name: "Front lawn" });
    expect(screen.getByTestId("text-layer-saved").textContent).toBe("propertyMaps.savedChanges:propertyMaps.savedPartName");
    expect(saveButton().disabled).toBe(true);
  });

  it("Save changes with a new file and name: upload-url → PUT → one PATCH { kmlPath, name }", async () => {
    mount();
    fireEvent.click(screen.getByTestId("button-edit-layer-l1"));
    choose(kml());
    await ready();
    fireEvent.change(screen.getByTestId("input-layer-name"), { target: { value: "Front lawn" } });
    save();
    await screen.findByTestId("text-layer-saved");
    expect(sequence()).toEqual([`POST ${base}/upload-url`, "PUT https://storage.test/put", `PATCH ${base}/l1`]);
    expect(fx.calls[2].body).toEqual({ kmlPath: "/objects/map-layers/co1/c1/9_zone.kml", name: "Front lawn" });
  });

  it("a failed PUT sends no POST, says nothing was changed, and Save retries without reading the file again", async () => {
    fx.putStatus = 500;
    mount();
    fireEvent.click(screen.getByTestId("button-upload-layer-native_grass"));
    choose(kml());
    await ready();
    save();
    expect((await screen.findByTestId("text-layer-error")).textContent).toBe("propertyMaps.fileUploadFailed propertyMaps.nothingChanged");
    expect(sequence()).toEqual([`POST ${base}/upload-url`, "PUT https://storage.test/put"]);
    expect(screen.getByTestId("staged-file-ready")).toBeTruthy();
    fx.putStatus = 200;
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    save();
    await screen.findByTestId("text-layer-saved");
    expect(sequence().slice(2)).toEqual([`POST ${base}/upload-url`, "PUT https://storage.test/put", `POST ${base}`]);
    expect(fx.parse).toHaveBeenCalledTimes(1);
  });

  it("a rejected PATCH shows the server message and keeps the uploaded file for the retry", async () => {
    fx.fail[`PATCH ${base}/l1`] = { status: 409, body: JSON.stringify({ code: "MAP_LAYER_FILE_MISSING", message: "The file didn't finish uploading. Try again." }) };
    mount();
    fireEvent.click(screen.getByTestId("button-edit-layer-l1"));
    choose(kml()); await ready();
    save();
    expect((await screen.findByTestId("text-layer-error")).textContent).toBe("The file didn't finish uploading. Try again. propertyMaps.nothingChanged");
    delete fx.fail[`PATCH ${base}/l1`];
    save();
    await screen.findByTestId("text-layer-saved");
    expect(sequence()).toEqual([`POST ${base}/upload-url`, "PUT https://storage.test/put", `PATCH ${base}/l1`, `PATCH ${base}/l1`]);
  });

  it("a MAP_LAYER_EXISTS create reopens as Edit with the file still staged", async () => {
    fx.fail[`POST ${base}`] = { status: 409, body: JSON.stringify({ code: "MAP_LAYER_EXISTS", message: "This property already has a Native Grass Areas layer. Upload to replace it." }) };
    fx.list = [layer({}), layer({ id: "ng", layerType: "native_grass", name: "Native Grass Areas", color: "#ADFF2F" })];
    mount();
    fireEvent.click(screen.getByTestId("button-upload-layer-native_grass"));
    choose(kml()); await ready();
    save();
    expect((await screen.findByTestId("text-layer-notice")).textContent).toBe("propertyMaps.addedBySomeoneElse");
    expect(screen.getByTestId("text-layer-editor-title").textContent).toBe("propertyMaps.editorEdit:Native Grass Areas");
    expect(screen.getByTestId("staged-file-ready")).toBeTruthy();
    expect(screen.queryByTestId("text-layer-error")).toBeNull();
    expect(saveButton().textContent).toBe("propertyMaps.saveChanges");
    save();
    await screen.findByTestId("text-layer-saved");
    expect(sequence()).toEqual([`POST ${base}/upload-url`, "PUT https://storage.test/put", `POST ${base}`, `GET ${base}`, `PATCH ${base}/ng`]);
    expect(fx.calls.at(-1)!.body).toEqual({ kmlPath: "/objects/map-layers/co1/c1/9_zone.kml" });
  });

  it("only one save runs at a time: a drop on another card during a save waits", async () => {
    let release!: () => void;
    fx.putGate = new Promise<void>(r => { release = r; });
    mount();
    fireEvent.click(screen.getByTestId("button-edit-layer-l1"));
    choose(kml()); await ready();
    save();
    await waitFor(() => expect(saveButton().textContent).toBe("propertyMaps.saving"));
    expect((screen.getByTestId("button-cancel-layer-edit") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("button-upload-layer-native_grass") as HTMLButtonElement).disabled).toBe(true);
    drop(screen.getByTestId("layer-card-native_grass"), kml("other.kml"));
    expect(screen.getByTestId("text-layer-notice").textContent).toBe("propertyMaps.waitForUpload");
    expect(screen.getByTestId("text-layer-editor-title").textContent).toBe("propertyMaps.editorEdit:Mowing Zones");
    await act(async () => { release(); });
    await screen.findByTestId("text-layer-saved");
  });
});

describe("MapLayerUploadPanel — file checks", () => {
  const openNew = () => fireEvent.click(screen.getByTestId("button-upload-layer-native_grass"));

  it("a zero-shape file and an unreadable file show their messages and send nothing", async () => {
    mount(); openNew();
    fx.parse.mockImplementationOnce(async () => fc(0));
    choose(kml());
    expect((await screen.findByTestId("text-file-read-error")).textContent).toBe("propertyMaps.fileNoShapes");
    expect(screen.getByTestId("button-choose-another-file")).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    fx.parse.mockImplementationOnce(async () => { throw new Error("Invalid KML: XML parser error"); });
    choose(kml("bad.kml"));
    await waitFor(() => expect(screen.getByTestId("text-file-read-error").textContent).toBe("propertyMaps.fileReadFailed:Invalid KML: XML parser error"));
    expect(saveButton().disabled).toBe(true);
    expect(fx.calls).toHaveLength(0);
  });

  it("rejects a .pdf, a file over 25 MB and an empty file before reading; a two-file drop uses the first", async () => {
    mount(); openNew();
    choose(kml("plan.pdf"));
    expect(screen.getByTestId("text-layer-file-error").textContent).toBe("propertyMaps.fileTypeInvalid");
    const big = kml("big.kml"); Object.defineProperty(big, "size", { value: 25 * 1024 * 1024 + 1 });
    choose(big);
    expect(screen.getByTestId("text-layer-file-error").textContent).toBe("propertyMaps.fileTooLarge");
    choose(kml("empty.kml", ""));
    expect(screen.getByTestId("text-layer-file-error").textContent).toBe("propertyMaps.fileEmpty");
    expect(fx.parse).not.toHaveBeenCalled();
    drop(screen.getByTestId("dropzone-map-layer"), kml("first.kml"), kml("second.kml"));
    expect(screen.getByTestId("text-layer-notice").textContent).toBe("propertyMaps.oneFileOnly:first.kml");
    await ready();
    expect(screen.getByTestId("text-staged-file-name").textContent).toBe("first.kml");
    expect(fx.parse).toHaveBeenCalledTimes(1);
    expect(fx.calls).toHaveLength(0);
  });

  it("a new layer without a file cannot be saved", () => {
    mount(); openNew();
    expect(saveButton().disabled).toBe(true);
  });
});

describe("MapLayerUploadPanel — custom layers", () => {
  const layers = () => [layer({}), layer({ id: "cu", category: "custom", layerType: "custom", name: "Dog Park", color: "#1E90FF" })];

  it("offers only custom colors, disables those used by other custom layers and pre-selects the first free one", async () => {
    mount(layers());
    fireEvent.click(screen.getByTestId("button-add-custom-layer"));
    expect(screen.getByTestId("text-layer-editor-title").textContent).toBe("propertyMaps.editorAddCustom");
    for (const entry of MAP_LAYER_CATALOG) expect(screen.queryByTestId(`color-${entry.color.slice(1)}`)).toBeNull();
    expect((screen.getByTestId("color-1E90FF") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("color-7FFF00").getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByTestId("input-layer-name") as HTMLInputElement).value).toBe("");
    choose(kml()); await ready();
    expect(saveButton().disabled).toBe(true);
    fireEvent.change(screen.getByTestId("input-layer-name"), { target: { value: " dog park " } });
    save();
    expect(screen.getByTestId("text-layer-error").textContent).toBe("propertyMaps.duplicateCustomName:dog park");
    expect(fx.calls).toHaveLength(0);
    fireEvent.change(screen.getByTestId("input-layer-name"), { target: { value: "Pond" } });
    fireEvent.click(screen.getByTestId("color-FF1493"));
    save();
    await screen.findByTestId("text-layer-saved");
    expect(fx.calls.at(-1)!.body).toEqual({ name: "Pond", layerType: "custom", category: "custom", kmlPath: "/objects/map-layers/co1/c1/9_zone.kml", color: "#FF1493" });
    expect(screen.getByTestId("layer-card-custom-new1")).toBeTruthy();
  });

  it("changing an existing custom layer's color sends one PATCH { color }", async () => {
    mount(layers());
    fireEvent.click(screen.getByTestId("button-edit-layer-cu"));
    expect(screen.getByTestId("color-1E90FF").getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByTestId("color-1E90FF") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("color-FFFFFF"));
    save();
    await screen.findByTestId("text-layer-saved");
    expect(sequence()).toEqual([`PATCH ${base}/cu`]);
    expect(fx.calls[0].body).toEqual({ color: "#FFFFFF" });
  });

  it("with no free custom color, a new custom layer shows the message and the drop area is disabled", () => {
    const all = ["#7FFF00", "#FF1493", "#00FF7F", "#FF4500", "#1E90FF", "#FFFFFF"].map((color, i) =>
      layer({ id: `c${i}`, category: "custom", layerType: "custom", name: `C${i}`, color }));
    mount(all);
    fireEvent.click(screen.getByTestId("button-add-custom-layer"));
    expect(screen.getByTestId("text-no-custom-colors").textContent).toBe("propertyMaps.allCustomColorsInUse");
    expect((screen.getByTestId("button-choose-layer-file") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("dropzone-map-layer").getAttribute("aria-disabled")).toBe("true");
  });
});

describe("MapLayerUploadPanel — delete and cancel", () => {
  it("Delete opens the confirm dialog; DELETE is sent only after confirming", async () => {
    mount();
    fireEvent.click(screen.getByTestId("button-edit-layer-l1"));
    fireEvent.click(screen.getByTestId("button-delete-layer-l1"));
    expect(await screen.findByText("propertyMaps.deleteConfirmTitle:Mowing Zones")).toBeTruthy();
    expect(fx.calls).toHaveLength(0);
    fireEvent.click(screen.getByTestId("button-confirm-delete-layer"));
    await waitFor(() => expect(sequence()).toEqual([`DELETE ${base}/l1`]));
    await waitFor(() => expect(screen.queryByTestId("map-layer-editor")).toBeNull());
    expect(fx.toast).toHaveBeenCalledWith({ title: "propertyMaps.layerDeleted" });
  });

  it("a failed delete shows the server message inline", async () => {
    fx.fail[`DELETE ${base}/l1`] = { status: 409, body: JSON.stringify({ code: "X", message: "This layer is in use." }) };
    mount();
    fireEvent.click(screen.getByTestId("button-edit-layer-l1"));
    fireEvent.click(screen.getByTestId("button-delete-layer-l1"));
    fireEvent.click(await screen.findByTestId("button-confirm-delete-layer"));
    expect((await screen.findByTestId("text-layer-error")).textContent).toBe("This layer is in use.");
  });

  it("Cancel and Esc discard staged changes and send nothing", async () => {
    mount();
    fireEvent.click(screen.getByTestId("button-edit-layer-l1"));
    choose(kml()); await ready();
    fireEvent.change(screen.getByTestId("input-layer-name"), { target: { value: "Changed" } });
    fireEvent.keyDown(screen.getByTestId("input-layer-name"), { key: "Escape" });
    expect(screen.queryByTestId("map-layer-editor")).toBeNull();
    fireEvent.click(screen.getByTestId("button-edit-layer-l1"));
    expect(screen.queryByTestId("staged-file-ready")).toBeNull();
    expect((screen.getByTestId("input-layer-name") as HTMLInputElement).value).toBe("Mowing Zones");
    choose(kml()); await ready();
    fireEvent.click(screen.getByTestId("button-cancel-layer-edit"));
    expect(screen.queryByTestId("map-layer-editor")).toBeNull();
    expect(fx.calls).toHaveLength(0);
  });
});
