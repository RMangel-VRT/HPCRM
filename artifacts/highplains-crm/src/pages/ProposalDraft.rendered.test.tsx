// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Route, Router, Switch } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import i18n from "@/i18n";
import LegacyProposalRedirect from "./LegacyProposalRedirect";
import { LegacyProposalModal } from "@/components/proposals/LegacyProposalModal";
import type { ProposalWithDetails } from "@shared/schema";

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u", accessRole: "office", activeRole: "office", activeCompanyId: "c" } }) }));
vi.mock("@/components/companyDocuments/DocumentPreview", () => ({
  PdfPixelPreview: (p: { url: string; testId?: string }) => <div data-testid={p.testId} data-url={p.url} />,
}));

const path = "/dashboard/tools/proposals";
const base = {
  id: "historical",
  companyId: "c",
  title: "Old garden project",
  proposalNumber: "P-0001",
  customerName: "Synthetic customer",
  customerId: "cust-42",
  proposalDate: "2026-11-03",
  status: "draft",
  estimateId: null,
  ticketId: "t-1",
  ticketTitle: "Front bed remodel",
  files: [],
  versions: [],
  plantItems: [],
  scopeOfWork: "Scope preserved",
} as unknown as ProposalWithDetails;

const version = {
  id: "saved",
  companyId: "c",
  proposalId: "historical",
  title: base.title,
  versionNumber: 2,
  proposalDate: base.proposalDate,
  pdfStoragePath: "/objects/final-v2.pdf",
  finalizedAt: "2026-11-04T12:00:00Z",
  finalizedByName: "Randy",
};

function mountRedirect(route: string, response: Response) {
  const fetchSpy = vi.fn(async () => response);
  vi.stubGlobal("fetch", fetchSpy);
  const loc = memoryLocation({ path: route, record: true });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Router hook={loc.hook}>
        <Switch>
          <Route path={`${path}/:id/versions/:versionId`} component={LegacyProposalRedirect} />
          <Route path={`${path}/:id`} component={LegacyProposalRedirect} />
          <Route path={path} component={LegacyProposalRedirect} />
        </Switch>
      </Router>
    </QueryClientProvider>,
  );
  return { loc, fetchSpy };
}

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await i18n.changeLanguage("en");
});

describe("retired proposal URL redirects", () => {
  it("redirects bare /dashboard/tools/proposals to /dashboard/customers without fetching", async () => {
    const { loc, fetchSpy } = mountRedirect(path, new Response("[]", { status: 200 }));
    await waitFor(() => expect(loc.history.at(-1)).toBe("/dashboard/customers"));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("redirects /dashboard/tools/proposals/:id to the owning customer's Legacy proposals view with modal param", async () => {
    const { loc } = mountRedirect(
      `${path}/${base.id}`,
      new Response(JSON.stringify(base), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    await waitFor(() =>
      expect(loc.history.at(-1)).toBe("/dashboard/customers/cust-42?tab=projects&view=past-proposals&proposal=historical"),
    );
  });

  it("redirects /dashboard/tools/proposals/:id/versions/:versionId to the owning customer's Legacy proposals view", async () => {
    const { loc } = mountRedirect(
      `${path}/${base.id}/versions/saved`,
      new Response(JSON.stringify(base), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    await waitFor(() =>
      expect(loc.history.at(-1)).toBe("/dashboard/customers/cust-42?tab=projects&view=past-proposals&proposal=historical"),
    );
  });

  it("redirects unknown or foreign proposal IDs (404) to /dashboard/customers", async () => {
    const { loc } = mountRedirect(`${path}/foreign-id`, new Response("Not found", { status: 404 }));
    await waitFor(() => expect(loc.history.at(-1)).toBe("/dashboard/customers"));
  });
});

describe("LegacyProposalModal (read-only archive)", () => {
  it("renders stored final PDF preview and Download PDF / Download files actions only", async () => {
    const finalized = {
      ...base,
      status: "finalized",
      versions: [version, { ...version, id: "older", versionNumber: 1, pdfStoragePath: "/objects/v1.pdf" }],
      files: [
        { id: "f1", companyId: "c", proposalId: base.id, filename: "retained.pdf", fileType: "estimate_pdf", mimeType: "application/pdf", storageObjectPath: "/objects/original-a" },
        { id: "f2", companyId: "c", proposalId: base.id, filename: "yard.jpg", fileType: "photo", mimeType: "image/jpeg", storageObjectPath: "/objects/yard.jpg" },
      ],
    } as unknown as ProposalWithDetails;

    render(<LegacyProposalModal proposal={finalized} companyId="c" onClose={() => {}} />);

    expect(screen.getByTestId("text-legacy-proposal-eyebrow").textContent).toBe("Legacy proposal");
    expect(screen.getByTestId("text-legacy-proposal-title").textContent).toBe("Old garden project");
    expect(screen.getByTestId("text-legacy-proposal-number").textContent).toBe("P-0001");
    expect(screen.getByTestId("text-legacy-proposal-customer").textContent).toBe("Synthetic customer");
    expect(screen.getByTestId("text-legacy-proposal-ticket").textContent).toBe("Front bed remodel");

    const preview = screen.getByTestId("legacy-proposal-pdf-preview");
    expect(preview.getAttribute("data-url")).toBe("/api/proposals/historical/versions/saved/download?inline=1");
    expect(screen.getByTestId("button-legacy-download-pdf").getAttribute("href")).toBe("/api/proposals/historical/versions/saved/download");
    expect(screen.getByTestId("button-legacy-download-file-f1").getAttribute("href")).toBe("/api/proposals/historical/files/f1/download");
    expect(screen.getByTestId("button-legacy-download-file-f2").getAttribute("href")).toBe("/api/proposals/historical/files/f2/download");

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /edit|finalize|delete|link|worksheet/i })).toBeNull();
  });

  it("falls back to uploaded PDF file when no finalized version exists", () => {
    const withUploadedPdf = {
      ...base,
      files: [
        { id: "f1", companyId: "c", proposalId: base.id, filename: "qb-estimate.pdf", fileType: "estimate_pdf", mimeType: "application/pdf", storageObjectPath: "/objects/qb.pdf" },
      ],
    } as unknown as ProposalWithDetails;

    render(<LegacyProposalModal proposal={withUploadedPdf} companyId="c" onClose={() => {}} />);
    expect(screen.getByTestId("legacy-proposal-pdf-preview").getAttribute("data-url")).toBe("/api/proposals/historical/files/f1/download?inline=1");
    expect(screen.getByTestId("button-legacy-download-pdf").getAttribute("href")).toBe("/api/proposals/historical/files/f1/download");
  });

  it("shows read-only text fields fallback when no stored PDF exists and localizes in Spanish", async () => {
    await i18n.changeLanguage("es");
    render(<LegacyProposalModal proposal={base} companyId="c" onClose={() => {}} />);
    expect(screen.getByTestId("text-legacy-proposal-eyebrow").textContent).toBe("Propuesta heredada");
    expect(screen.getByTestId("legacy-proposal-text-fallback")).toBeTruthy();
    expect(screen.getByTestId("text-legacy-proposal-scope").textContent).toBe("Scope preserved");
    expect(screen.queryByTestId("legacy-proposal-pdf-preview")).toBeNull();
    expect(screen.queryByTestId("button-legacy-download-pdf")).toBeNull();
  });
});
