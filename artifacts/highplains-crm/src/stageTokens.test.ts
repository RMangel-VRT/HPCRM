import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// Project Center PC0: stage, tool and draft tokens, and the ticket hues that follow them.
const css = readFileSync(path.join(import.meta.dirname, "index.css"), "utf8");

function themeBlock(selector: ":root" | ".dark"): Map<string, string> {
  const start = css.search(new RegExp(`^${selector.replace(".", "\\.")} \\{`, "m"));
  expect(start, `${selector} block`).toBeGreaterThanOrEqual(0);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("\n}", start));
  const tokens = new Map<string, string>();
  for (const m of body.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    tokens.set(m[1], m[2].trim());
  }
  return tokens;
}

const EXPECTED: Record<string, { light: string; dark: string }> = {
  "--stage-requests": { light: "#ad2169", dark: "#f47eb7" },
  "--stage-estimates": { light: "#a65a00", dark: "#ffa757" },
  "--stage-work": { light: "#005caa", dark: "#65b2ff" },
  "--stage-billing": { light: "#15803d", dark: "#65d894" },
  "--stage-closed": { light: "#5b6470", dark: "#afbac7" },
  "--tool-catalog": { light: "#6f6556", dark: "#c9bfae" },
  "--tool-settings": { light: "#4b5563", dark: "#aab3bf" },
  "--money-draft": { light: "#a8790d", dark: "#e2b84f" },
  "--money-draft-2": { light: "#d9b35a", dark: "#8a6a1c" },
  "--tt-request": { light: "var(--stage-requests)", dark: "var(--stage-requests)" },
  "--tt-estimate": { light: "var(--stage-estimates)", dark: "var(--stage-estimates)" },
  "--tt-project": { light: "var(--stage-work)", dark: "var(--stage-work)" },
  "--tt-invoice": { light: "var(--stage-billing)", dark: "var(--stage-billing)" },
  "--tt-rfp": { light: "#6536b4", dark: "#b49aff" },
  "--tt-extra": { light: "#0f766e", dark: "#5eead4" },
  // Unchanged by PC0.
  "--tt-todo": { light: "#5b6470", dark: "#afbac7" },
  "--tt-fallback": { light: "#5b6470", dark: "#afbac7" },
};

describe("Project Center stage colour tokens", () => {
  const light = themeBlock(":root");
  const dark = themeBlock(".dark");

  it.each(Object.entries(EXPECTED))("%s exists in light and dark with the agreed values", (token, value) => {
    expect(light.get(token)).toBe(value.light);
    expect(dark.get(token)).toBe(value.dark);
  });

  it("leaves the status dot scale unchanged", () => {
    expect(["open", "active", "waiting", "done", "lost"].map(k => light.get(`--ts-${k}`)))
      .toEqual(["#787468", "#2f6cad", "#a8790d", "#4f8524", "#a83a2b"]);
    expect(["open", "active", "waiting", "done", "lost"].map(k => dark.get(`--ts-${k}`)))
      .toEqual(["#a3a08f", "#5b9bd9", "#dcb03c", "#8cc63f", "#e0705f"]);
  });

  it("no longer recolours won estimates away from the Work hue", () => {
    expect(css).not.toMatch(/\.opportunity-won\s*\{[^}]*--tt-project/);
  });
});
