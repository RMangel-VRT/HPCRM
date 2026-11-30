// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { SnowTriggerDepthDisplay, SnowTriggerDepthInputs } from "./SnowTriggerDepths";
import { buildFieldPatch, type FieldDraft } from "./contractSave";
import en from "@/i18n/locales/en";
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) =>
  key.split(".").reduce((value: any, part) => value?.[part], en) ?? key }) }));
afterEach(cleanup);
describe("snow depth inputs and displays", () => {
  it("prints zero, maximum and missing values without a warning flag", () => {
    const r = render(<SnowTriggerDepthDisplay snowWalksInches={0} snowDrivesInches={48} />);
    expect(screen.getByTestId("text-snow-depths").textContent).toBe("Walks 0” · Drives 48”");
    r.rerender(<SnowTriggerDepthDisplay snowWalksInches={null} snowDrivesInches={4.5} />);
    expect(screen.getByTestId("text-snow-depths").textContent).toBe("Walks Not stated · Drives 4.5”");
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("submits edits as numbers and explicit blank clears without touching wording", () => {
    const term = { snowPricing: "time_and_materials", snowFlatPriceCents: null,
      snowTriggers: "Signed wording", snowWalksInches: 2, snowDrivesInches: 4 };
    let patch: Record<string, unknown> = {};
    function Form() {
      const [draft, setDraft] = useState<FieldDraft>({});
      return <><SnowTriggerDepthInputs value={{ ...term, ...draft }}
        onChange={(key, raw) => setDraft(d => ({ ...d, [key]: raw }))} />
        <button onClick={() => { patch = buildFieldPatch(draft, term).patch; }}>Save</button></>;
    }
    render(<Form />);
    fireEvent.change(screen.getByLabelText(en.snowDepth.snowWalksInches), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText(en.snowDepth.snowDrivesInches), { target: { value: "" } });
    fireEvent.click(screen.getByText("Save"));
    expect(patch).toEqual({ snowWalksInches: 0, snowDrivesInches: null });
    expect(screen.getByText(en.snowDepth.help)).toBeTruthy();
  });
});
