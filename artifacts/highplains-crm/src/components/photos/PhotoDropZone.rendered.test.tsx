// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import i18n from "@/i18n";
import { PhotoDropZone } from "./PhotoDropZone";

afterEach(() => {
  cleanup();
});

function renderDropZone(props: Parameters<typeof PhotoDropZone>[0]) {
  return render(
    <I18nextProvider i18n={i18n}>
      <PhotoDropZone {...props} />
    </I18nextProvider>,
  );
}

describe("PhotoDropZone (IC18 §B0)", () => {
  it("renders file input with accept='image/*,.heic,.heif' and NO capture attribute", () => {
    renderDropZone({ multiple: true, onUploadFile: vi.fn().mockResolvedValue(undefined) });
    const input = screen.getByTestId("photo-drop-zone-input") as HTMLInputElement;
    expect(input.type).toBe("file");
    expect(input.getAttribute("accept")).toBe("image/*,.heic,.heif");
    expect(input.hasAttribute("capture")).toBe(false);
    expect(input.multiple).toBe(true);
  });

  it("opens the file picker when clicking anywhere in the drop box", () => {
    renderDropZone({ onUploadFile: vi.fn().mockResolvedValue(undefined) });
    const input = screen.getByTestId("photo-drop-zone-input") as HTMLInputElement;
    const clickSpy = vi.spyOn(input, "click");
    fireEvent.click(screen.getByTestId("photo-drop-zone-button"));
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it("uploads dropped files in multiple mode", async () => {
    const uploaded: string[] = [];
    const onUploadFile = vi.fn(async (file: File, onProgress: (pct: number) => void) => {
      onProgress(50);
      uploaded.push(file.name);
      onProgress(100);
    });
    renderDropZone({ multiple: true, onUploadFile });

    const f1 = new File(["a"], "one.heic", { type: "image/heic" });
    const f2 = new File(["b"], "two.png", { type: "image/png" });
    const button = screen.getByTestId("photo-drop-zone-button");
    fireEvent.dragOver(button);
    fireEvent.drop(button, { dataTransfer: { files: [f1, f2] } });

    await waitFor(() => expect(onUploadFile).toHaveBeenCalledTimes(2));
    expect(uploaded).toEqual(["one.heic", "two.png"]);
  });

  it("shows server error for a refused file while other files finish uploading", async () => {
    const serverMsg = "That file isn't a photo we can attach. Use a JPG, PNG or iPhone (HEIC) photo.";
    const succeeded: string[] = [];
    const onUploadFile = vi.fn(async (file: File, onProgress: (pct: number) => void) => {
      onProgress(40);
      if (file.name === "bad.pdf") {
        throw new Error(serverMsg);
      }
      succeeded.push(file.name);
      onProgress(100);
    });

    renderDropZone({ multiple: true, onUploadFile });
    const bad = new File(["%PDF-1.4"], "bad.pdf", { type: "application/pdf" });
    const good = new File(["img"], "good.jpg", { type: "image/jpeg" });

    fireEvent.drop(screen.getByTestId("photo-drop-zone-button"), {
      dataTransfer: { files: [bad, good] },
    });

    await waitFor(() => expect(onUploadFile).toHaveBeenCalledTimes(2));
    expect(succeeded).toEqual(["good.jpg"]);
    const errEl = await screen.findByTestId("photo-drop-zone-error");
    expect(errEl.textContent).toContain("bad.pdf");
    expect(errEl.textContent).toContain(serverMsg);
  });

  it("uploads only one file when multiple is false", async () => {
    const onUploadFile = vi.fn().mockResolvedValue(undefined);
    renderDropZone({ multiple: false, onUploadFile });
    const f1 = new File(["a"], "first.jpg", { type: "image/jpeg" });
    const f2 = new File(["b"], "second.jpg", { type: "image/jpeg" });
    fireEvent.drop(screen.getByTestId("photo-drop-zone-button"), {
      dataTransfer: { files: [f1, f2] },
    });
    await waitFor(() => expect(onUploadFile).toHaveBeenCalledTimes(1));
    expect(onUploadFile.mock.calls[0][0].name).toBe("first.jpg");
  });
});
