/* Minimal DOM matchers for rendered tests (jest-dom is not installed in this workspace). */
import { expect } from "vitest";

const el = (x: unknown) => x as HTMLElement | null;
expect.extend({
  toHaveTextContent(r: unknown, t: string) { const s = el(r)?.textContent ?? ""; return { pass: s.includes(t), message: () => `expected "${s}" to contain "${t}"` }; },
  toHaveAttribute(r: unknown, n: string, v?: string) { const a = el(r)?.getAttribute(n); return { pass: v === undefined ? a !== null && a !== undefined : a === v, message: () => `expected ${n}=${v}, got ${a}` }; },
  toBeInTheDocument(r: unknown) { return { pass: !!el(r) && document.body.contains(el(r)), message: () => "expected in document" }; },
});
declare module "vitest" {
  interface Assertion<T = any> { // eslint-disable-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars
    toHaveTextContent(t: string): void; toHaveAttribute(n: string, v?: string): void; toBeInTheDocument(): void;
  }
}
