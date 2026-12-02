import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, FileText, Mail, Plus, RotateCw, Search, Send, X } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { companyHeaders, formatCents } from "@/lib/hardscapeCatalog";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Pill } from "@/components/invoices/InvoiceStatusPill";
import {
  INVOICES_API, MONTHLY_RUN_API, formatDenver, invoiceErrorMessage, invoiceGet, invoiceSend, monthlyRunKeys, parseInvoiceError, useCompanyGuard,
} from "@/lib/invoices";
import type { InvoiceSendPreviewDto, MonthlySendListRow } from "@shared/schema";
import {
  isAmbiguousSendFailure, canRetry, defaultSelected, isSelectable, matchesFilter, matchesSearch, parseTestRecipients, rowStatus, runPool, sameList, validEmail,
  type RowStatus, type SendFilter, type SendOutcome,
} from "./sendModel";

export const SEND_CONCURRENCY = 4;
type SaveState = { state: "saving" | "saved" | "error"; message?: string; to?: string[] };
type Props = {
  companyId: string; userId: string; month: string; monthName: string; lang: string; userEmail: string;
  same: (c: string) => boolean; onRefresh: () => Promise<void>; externalBusy?: boolean;
  onRunningChange: (running: boolean) => void; onDoneChange: (done: boolean) => void;
};
export const sendListKey = (companyId: string, userId: string, month: string) => [...monthlyRunKeys.run(companyId, userId, month), "send-list"] as const;

export function ReviewSend({ companyId, userId, month, monthName, lang, userEmail, same: parentSame, onRefresh, externalBusy = false, onRunningChange, onDoneChange }: Props) {
  const { t } = useTranslation();
  // The review can unmount independently of its parent (for example a month change).
  const ownSame = useCompanyGuard(companyId);
  const same = (captured: string) => ownSame(captured) && parentSame(captured);
  const tr = (k: string, o?: Record<string, unknown>) => t(`invoiceCenter.monthly.review.${k}`, o ?? {}) as string;
  const { toast } = useToast();
  const list = useQuery<MonthlySendListRow[]>({
    queryKey: sendListKey(companyId, userId, month),
    queryFn: ({ signal }) => invoiceGet(`${MONTHLY_RUN_API}/send-list?month=${month}`, companyId, signal),
    enabled: !!companyId, staleTime: 5_000, refetchOnMount: "always",
  });
  const rows = useMemo(() => list.data ?? [], [list.data]);

  const [sel, setSel] = useState<Record<string, boolean>>({});
  const [edits, setEdits] = useState<Record<string, string[]>>({});
  const [saveChoice, setSaveChoice] = useState<Record<string, boolean>>({});
  const [saves, setSaves] = useState<Record<string, SaveState>>({});
  const [outcomes, setOutcomes] = useState<Record<string, SendOutcome>>({});
  const [filter, setFilter] = useState<SendFilter>("all");
  const [q, setQ] = useState("");
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<null | { done: number; total: number; failed: number; finished: boolean }>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [testOpen, setTestOpen] = useState(false);
  const [testTo, setTestTo] = useState(userEmail);
  const [testing, setTesting] = useState(false);

  const [savedTo, setSavedTo] = useState<Record<string, string[]>>({});
  const saveChains = useRef<Record<string, Promise<unknown>>>({});
  const toOf = (r: MonthlySendListRow) => edits[r.id] ?? r.defaultTo;
  // Dirty against what was actually saved, so a late save never marks newer edits as saved.
  const dirtyOf = (r: MonthlySendListRow) => !!edits[r.id] && !sameList(edits[r.id], savedTo[r.id] ?? r.defaultTo);
  const savingOf = (r: MonthlySendListRow) => saves[r.id]?.state === "saving";
  const selectedOf = (r: MonthlySendListRow) => isSelectable(r, outcomes[r.id]) && (r.id in sel ? sel[r.id] : defaultSelected(r));
  const statusOf = (r: MonthlySendListRow): RowStatus => rowStatus(r, selectedOf(r), toOf(r), outcomes[r.id]);

  const statuses = rows.map((r) => ({ r, s: statusOf(r) }));
  // The batch: ticked Ready rows plus ticked failures that are safe to resend.
  const ready = statuses.filter((x) => !savingOf(x.r) && selectedOf(x.r) && (x.s === "ready" || (x.s === "failed" && canRetry(x.r, toOf(x.r), outcomes[x.r.id]))));
  const counts = { all: rows.length, ready: ready.length, sent: statuses.filter((x) => x.s === "sent").length, held: statuses.filter((x) => x.s === "held").length };
  const readyTotal = ready.reduce((a, x) => a + x.r.amountCents, 0);
  const monthTotal = rows.reduce((a, r) => a + r.amountCents, 0);
  // Ready filter, count, tile and Send N all use the same batch set (includes ticked safe-to-retry failures).
  const readyIds = new Set(ready.map((x) => x.r.id));
  const visible = statuses.filter((x) => (filter === "ready" ? readyIds.has(x.r.id) : matchesFilter(x.s, filter)) && matchesSearch(x.r, toOf(x.r), q));
  const visibleSelectable = visible.filter((x) => isSelectable(x.r, outcomes[x.r.id]));
  const allVisibleOn = visibleSelectable.length > 0 && visibleSelectable.every((x) => selectedOf(x.r));
  // Step 4 is done when every ticked row is sent; held/unticked rows are ignored, unsafe locks are not.
  const done = rows.length > 0 && !running && counts.sent > 0 && !statuses.some((x) =>
    (selectedOf(x.r) && (x.s === "ready" || x.s === "failed" || x.s === "noEmail" || x.s === "working")) || (x.s === "failed" && outcomes[x.r.id]?.lock));
  const busy = running || externalBusy;

  // A fresh list is the server's word on uncertain sends: drop local locks once it lands.
  useEffect(() => {
    setOutcomes((p) => { let changed = false; const n = { ...p }; for (const k of Object.keys(n)) if (n[k].lock) { delete n[k]; changed = true; } return changed ? n : p; });
  }, [list.dataUpdatedAt]);

  const runningCb = useRef(onRunningChange); runningCb.current = onRunningChange;
  const doneCb = useRef(onDoneChange); doneCb.current = onDoneChange;
  useEffect(() => { runningCb.current(running); }, [running]);
  useEffect(() => { doneCb.current(done); }, [done]);

  const setOutcome = (id: string, o: SendOutcome) => setOutcomes((p) => ({ ...p, [id]: o }));
  const setSave = (id: string, s: SaveState) => setSaves((p) => ({ ...p, [id]: s }));

  function saveErrorText(e: unknown) {
    const { code } = parseInvoiceError(e);
    return (code && (t(`customerWizard.errors.${code}`, { defaultValue: "" }) as string)) || invoiceErrorMessage(e, t);
  }
  /** Same writer as Edit customer: PATCH the effective billing customer's setup. */
  function saveRecipients(r: MonthlySendListRow, to: string[], captured: string): Promise<boolean> {
    if (!same(captured)) return Promise.resolve(false);
    // Serialize per effective billing customer: each save re-reads updatedAt, a real conflict surfaces as 409.
    const key = r.billingCustomerId;
    const prev = saveChains.current[key] ?? Promise.resolve();
    setSave(r.id, { state: "saving" });
    const next = prev.catch(() => undefined).then(() => saveRecipientsNow(r, to, captured));
    saveChains.current[key] = next;
    return next;
  }
  async function saveRecipientsNow(r: MonthlySendListRow, to: string[], captured: string): Promise<boolean> {
    const url = `/api/customers/${encodeURIComponent(r.billingCustomerId)}/setup`;
    try {
      if (!same(captured)) return false;
      const setup = await invoiceGet<{ customer?: { updatedAt?: string } }>(url, captured);
      if (!same(captured)) return false;
      await invoiceSend("PATCH", url, captured, { customer: { billingEmails: to }, expectedUpdatedAt: setup?.customer?.updatedAt });
      if (!same(captured)) return false;
      setSavedTo((p) => ({ ...p, [r.id]: to }));
      setSave(r.id, { state: "saved", to });
      return true;
    } catch (e) {
      if (same(captured)) setSave(r.id, { state: "error", message: saveErrorText(e) });
      return false;
    }
  }

  async function sendOne(r: MonthlySendListRow, captured: string, tick: (ok: boolean) => void) {
    if (!same(captured)) return;
    const to = toOf(r);
    if (dirtyOf(r) && (saveChoice[r.id] ?? true)) {
      if (!(await saveRecipients(r, to, captured))) {
        if (same(captured)) setOutcome(r.id, { state: "error", message: tr("notSentSaveFailed") });
        tick(false);
        return;
      }
    }
    if (!same(captured)) return;
    setOutcome(r.id, { state: "working" });
    try {
      await invoiceSend("POST", `${INVOICES_API}/${encodeURIComponent(r.id)}/send`, captured, { to });
      if (!same(captured)) return;
      setOutcome(r.id, { state: "ok", at: new Date().toISOString() });
      tick(true);
    } catch (e) {
      if (!same(captured)) return;
      const { status, code } = parseInvoiceError(e);
      setOutcome(r.id, { state: "error", message: invoiceErrorMessage(e, t), lock: isAmbiguousSendFailure(status, code) });
      tick(false);
    }
  }

  async function sendRows(targets: MonthlySendListRow[]) {
    if (!targets.length || busy || !same(companyId)) return;
    const captured = companyId;
    let ok = 0; let bad = 0;
    setRunning(true);
    setProgress({ done: 0, total: targets.length, failed: 0, finished: false });
    await runPool(targets, SEND_CONCURRENCY, (r) => sendOne(r, captured, (good) => {
      if (good) ok++; else bad++;
      if (same(captured)) setProgress({ done: ok + bad, total: targets.length, failed: bad, finished: false });
    }), () => same(captured));
    if (!same(captured)) return;
    setProgress({ done: ok + bad, total: targets.length, failed: bad, finished: true });
    setRunning(false);
    toast({ title: tr("sentToast", { count: ok }), description: bad ? tr("failedToast", { count: bad }) : undefined, variant: bad ? "destructive" : undefined });
    await onRefresh();
  }

  async function sendTest(id: string) {
    const to = parseTestRecipients(testTo);
    const row = rows.find((r) => r.id === id);
    if (!to || !row) return;
    const captured = companyId;
    if (!same(captured)) return;
    setTesting(true);
    try {
      const res = await invoiceSend<{ ok: true; number: string; to: string[] }>("POST", `${INVOICES_API}/${encodeURIComponent(id)}/send-test`, captured, { to });
      if (!same(captured)) return;
      toast({ title: tr("testSent", { number: res?.number ?? row.number, to: (res?.to ?? to).join(", ") }) });
      setTestOpen(false);
    } catch (e) {
      if (same(captured)) toast({ title: tr("testFailed"), description: invoiceErrorMessage(e, t), variant: "destructive" });
    } finally { if (same(captured)) setTesting(false); }
  }

  const testTarget = previewId ?? ready[0]?.r.id ?? null;
  const testTargetRow = rows.find((r) => r.id === testTarget);
  const testValid = !!parseTestRecipients(testTo);

  if (list.isLoading) return (
    <section className="mt-4 space-y-3" data-testid="review-send-loading">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-20" />)}</div>
      <Skeleton className="h-9 w-full" />
      {[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-12 w-full" />)}
    </section>
  );
  if (list.isError) return (
    <div role="alert" className="mt-4 flex flex-wrap items-center gap-3 rounded-md border bg-card px-4 py-5 text-sm" data-testid="review-send-error">
      <AlertTriangle aria-hidden className="h-4 w-4 text-destructive" />
      <span className="text-destructive">{invoiceErrorMessage(list.error, t)}</span>
      <Button size="sm" variant="outline" onClick={() => void list.refetch()} data-testid="button-send-list-retry">{t("invoiceCenter.retry")}</Button>
    </div>
  );
  if (!rows.length) return null;

  const previewRow = rows.find((r) => r.id === previewId) ?? null;
  const filters: SendFilter[] = ["all", "ready", "sent", "held"];

  return (
    <section className="mt-4" aria-label={tr("title")} data-testid="section-review-send">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { id: "ready", accent: "border-t-[hsl(var(--est-warn))]", label: tr("tiles.ready"), value: String(counts.ready), sub: tr("tiles.readySub", { amount: formatCents(readyTotal, lang) }) },
          { id: "sent", accent: "border-t-[hsl(var(--success))]", label: tr("tiles.sent"), value: String(counts.sent), sub: tr("tiles.sentSub") },
          { id: "held", accent: "border-t-muted-foreground/50", label: tr("tiles.held"), value: String(counts.held), sub: tr("tiles.heldSub") },
          { id: "monthTotal", accent: "border-t-[color:var(--ts-active)]", label: t("invoiceCenter.monthly.tiles.total", { month: monthName }), value: formatCents(monthTotal, lang), sub: tr("tiles.totalSub", { count: rows.length }) },
        ].map((tile) => (
          <div key={tile.id} className={cn("rounded-md border border-t-[3px] bg-card px-4 py-3", tile.accent)} data-testid={`tile-send-${tile.id}`}>
            <p className="text-xs text-muted-foreground">{tile.label}</p>
            <p className="mt-0.5 text-xl font-semibold tabular-nums" data-testid={`text-tile-send-${tile.id}`}>{tile.value}</p>
            <p className="text-[11px] text-muted-foreground">{tile.sub}</p>
          </div>
        ))}
      </div>

      {progress && (
        <div className="mt-3 rounded-md border bg-card px-4 py-2.5" role="status" aria-live="polite" data-testid="panel-send-progress">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="font-semibold" data-testid="text-send-progress">
              {progress.finished ? tr("progressDone", { sent: progress.done - progress.failed, failed: progress.failed }) : tr("progress", { done: progress.done, total: progress.total })}
            </span>
            <span className="tabular-nums text-muted-foreground">{progress.done} / {progress.total}</span>
          </div>
          <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-muted">
            <div className="h-full origin-left rounded-full bg-[hsl(var(--success))] transition-transform duration-300"
              style={{ transform: `scaleX(${progress.total ? progress.done / progress.total : 0})` }} />
          </div>
          {!progress.finished && <p className="mt-1 text-[11px] text-muted-foreground">{tr("progressNote", { count: SEND_CONCURRENCY })}</p>}
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="toolbar-send">
        <div className="relative min-w-[220px] flex-[0_1_300px]">
          <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("search")} aria-label={tr("search")}
            className="h-8 w-full rounded-md border bg-background pl-8 pr-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid="input-send-search" />
        </div>
        <div role="group" aria-label={tr("filterLabel")} className="flex overflow-hidden rounded-md border" data-testid="filter-send">
          {filters.map((f) => (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)} data-testid={`filter-send-${f}`}
              className={cn("border-l px-3 py-1 text-sm first:border-l-0", filter === f ? "bg-muted font-semibold text-foreground" : "bg-background text-muted-foreground hover:bg-muted/50")}>
              {tr(`filter.${f}`)} <span className="tabular-nums">{counts[f]}</span>
            </button>
          ))}
        </div>
        <span className="flex-1" />
        <Popover open={testOpen} onOpenChange={(o) => { setTestOpen(o); if (o && !testTo) setTestTo(userEmail); }}>
          <PopoverTrigger asChild>
            <Button size="sm" variant="outline" disabled={!rows.length} data-testid="button-send-test"><Mail className="mr-1 h-3.5 w-3.5" />{tr("sendTest")}</Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80" data-testid="popover-send-test">
            <form onSubmit={(e) => { e.preventDefault(); if (testTarget) void sendTest(testTarget); }}>
              <label htmlFor="send-test-to" className="text-xs text-muted-foreground">
                {testTargetRow ? tr("testLabel", { number: testTargetRow.number }) : tr("testNoTarget")}
              </label>
              <input id="send-test-to" value={testTo} onChange={(e) => setTestTo(e.target.value)} autoComplete="email"
                className="mt-1 h-8 w-full rounded-md border bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid="input-test-to" />
              {!testValid && testTo.trim() !== "" && <p className="mt-1 text-[11px] text-destructive" data-testid="error-test-to">{tr("testInvalid")}</p>}
              <p className="mt-1.5 text-[11px] text-muted-foreground">{tr("testNote")}</p>
              <div className="mt-2 flex justify-end">
                <Button size="sm" type="submit" disabled={!testTarget || !testValid || testing} data-testid="button-send-test-go">
                  {testing ? tr("testSending") : tr("testGo")}
                </Button>
              </div>
            </form>
          </PopoverContent>
        </Popover>
        <Button size="sm" disabled={!ready.length || busy} onClick={() => void sendRows(ready.map((x) => x.r))} data-testid="button-send-selected">
          <Send className="mr-1 h-3.5 w-3.5" />{running ? tr("sending") : ready.length ? tr("sendSelected", { count: ready.length }) : tr("nothingSelected")}
        </Button>
      </div>

      <div className="mt-2 overflow-x-auto rounded-md border bg-card">
        <table className="w-full text-sm" data-testid="table-review-send">
          <thead className="bg-muted/40 text-left text-[11px] uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="w-9 px-3 py-2">
                <Checkbox checked={allVisibleOn} disabled={!visibleSelectable.length || busy} aria-label={tr("selectAll")} data-testid="checkbox-send-all"
                  onCheckedChange={(v) => setSel((p) => { const n = { ...p }; for (const x of visibleSelectable) n[x.r.id] = v === true; return n; })} />
              </th>
              <th className="px-3 py-2 font-medium">{tr("col.invoice")}</th>
              <th className="px-3 py-2 font-medium">{tr("col.customer")}</th>
              <th className="px-3 py-2 text-right font-medium">{tr("col.amount")}</th>
              <th className="px-3 py-2 font-medium">{tr("col.sendTo")}</th>
              <th className="px-3 py-2 font-medium">{tr("col.status")}</th>
              <th className="px-3 py-2"><span className="sr-only">{tr("preview")}</span></th>
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 && (
              <tr><td colSpan={7} className="px-4 py-8 text-center text-sm text-muted-foreground" data-testid="empty-send-filter">{tr("noMatch")}</td></tr>
            )}
            {visible.map(({ r, s }) => (
              <SendRow key={r.id} row={r} status={s} selected={selectedOf(r)} selectable={isSelectable(r, outcomes[r.id]) && !busy}
                editable={s !== "sent" && s !== "working" && !busy && !savingOf(r)}
                retryable={canRetry(r, toOf(r), outcomes[r.id]) && !savingOf(r)} to={toOf(r)} dirty={dirtyOf(r)} saveChoice={saveChoice[r.id] ?? true}
                save={saves[r.id]} outcome={outcomes[r.id]} lang={lang} running={busy}
                onSelect={(v) => setSel((p) => ({ ...p, [r.id]: v }))}
                onTo={(to) => { setEdits((p) => ({ ...p, [r.id]: to })); setSaves((p) => { if (p[r.id]?.state === "saving") return p; const n = { ...p }; delete n[r.id]; return n; }); }}
                onSaveChoice={(v) => setSaveChoice((p) => ({ ...p, [r.id]: v }))}
                onSaveNow={() => { if (!savingOf(r)) void saveRecipients(r, toOf(r), companyId); }}
                onRetry={() => void sendRows([r])} onPreview={() => setPreviewId(r.id)} />
            ))}
          </tbody>
        </table>
      </div>

      <PreviewDrawer row={previewRow} companyId={companyId} userId={userId} to={previewRow ? toOf(previewRow) : []} lang={lang}
        sent={previewRow ? statusOf(previewRow) === "sent" : false} running={busy} same={same} testTo={testTo} setTestTo={setTestTo}
        testing={testing} onClose={() => setPreviewId(null)} onTest={(id) => void sendTest(id)}
        onSend={(r) => { setPreviewId(null); setSel((p) => ({ ...p, [r.id]: true })); void sendRows([r]); }}
        canSend={previewRow ? isSelectable(previewRow, outcomes[previewRow.id]) && toOf(previewRow).length > 0 && !savingOf(previewRow) : false} />
    </section>
  );
}

function StatusCell({ row, status, outcome, lang }: { row: MonthlySendListRow; status: RowStatus; outcome?: SendOutcome; lang: string }) {
  const { t } = useTranslation();
  const tr = (k: string, o?: Record<string, unknown>) => t(`invoiceCenter.monthly.review.${k}`, o ?? {}) as string;
  const id = `status-send-${row.id}`;
  const red = (label: string) => (
    <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-destructive/40 bg-destructive/10 px-2 py-px text-[11px] font-medium leading-[18px] text-destructive" data-testid={id}>
      <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />{label}
    </span>
  );
  switch (status) {
    case "working": return <Pill tone="info" testId={id}><span className="motion-safe:animate-pulse">{tr("status.working")}</span></Pill>;
    case "sent": {
      const at = outcome?.at ?? row.lastSentAt;
      return <Pill tone="ok" testId={id}>{at ? tr("status.sentOn", { date: formatDenver(at, lang, false) }) : tr("status.sent")}</Pill>;
    }
    case "failed": return red(tr("status.failed"));
    case "noEmail": return red(tr("status.noEmail"));
    case "blocked": return red(tr(`blocked.${row.blocked}`, { defaultValue: tr("blocked.other") }));
    case "held": return <Pill tone="muted" testId={id}>{tr("status.held")}</Pill>;
    default: return <Pill tone="warn" testId={id}>{tr("status.ready")}</Pill>;
  }
}

function SendRow({ row, status, selected, selectable, editable, retryable, to, dirty, saveChoice, save, outcome, lang, running, onSelect, onTo, onSaveChoice, onSaveNow, onRetry, onPreview }: {
  row: MonthlySendListRow; status: RowStatus; selected: boolean; selectable: boolean; editable: boolean; retryable: boolean; to: string[]; dirty: boolean;
  saveChoice: boolean; save?: SaveState; outcome?: SendOutcome; lang: string; running: boolean;
  onSelect: (v: boolean) => void; onTo: (to: string[]) => void; onSaveChoice: (v: boolean) => void; onSaveNow: () => void; onRetry: () => void; onPreview: () => void;
}) {
  const { t } = useTranslation();
  const tr = (k: string, o?: Record<string, unknown>) => t(`invoiceCenter.monthly.review.${k}`, o ?? {}) as string;
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);
  const billName = row.billingCustomerName || row.customerName;

  function commit() {
    const v = validEmail(draft);
    if (!v) { setInvalid(true); return; }
    if (!to.some((x) => x.toLowerCase() === v.toLowerCase())) onTo([...to, v]);
    setDraft(""); setInvalid(false); setAdding(false);
  }

  return (
    <tr className={cn("border-t align-top", selected && status === "ready" && "bg-[hsl(var(--rail-active-icon))]/[0.04]", status === "sent" && "text-muted-foreground",
      status === "failed" && "bg-destructive/5")} data-testid={`row-send-${row.id}`} data-status={status}>
      <td className="px-3 py-2.5">
        <Checkbox checked={selected} disabled={!selectable} onCheckedChange={(v) => onSelect(v === true)}
          aria-label={tr("selectRow", { number: row.number })} data-testid={`checkbox-send-${row.id}`} />
      </td>
      <td className="whitespace-nowrap px-3 py-2.5 font-semibold tabular-nums" data-testid={`text-send-number-${row.id}`}>{row.number}</td>
      <td className="px-3 py-2.5">
        <div className="font-medium text-foreground">{row.customerName}</div>
        <div className="text-xs text-muted-foreground">
          {row.contractName || null}
          {row.sendMonthlyStatement && <span className="text-[hsl(var(--est-warn))]" data-testid={`text-statement-${row.id}`}>{row.contractName ? " · " : ""}{tr("statementNote")}</span>}
        </div>
      </td>
      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{formatCents(row.amountCents, lang)}</td>
      <td className="min-w-[260px] px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-1.5" data-testid={`chips-send-${row.id}`}>
          {to.map((e) => editable ? (
            <span key={e} className="inline-flex items-center gap-0.5 rounded-full border bg-background py-0.5 pl-2.5 pr-1 text-xs" data-testid={`chip-${row.id}-${e}`}>
              {e}
              <button type="button" onClick={() => onTo(to.filter((x) => x !== e))} aria-label={tr("removeEmail", { email: e })}
                className="rounded-full px-1 text-muted-foreground hover:bg-muted hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid={`button-remove-${row.id}-${e}`}>
                <X aria-hidden className="h-3 w-3" />
              </button>
            </span>
          ) : (
            <span key={e} className="rounded-full border bg-muted/40 px-2.5 py-0.5 text-xs">{e}</span>
          ))}
          {editable && (adding ? (
            <input autoFocus value={draft} placeholder={tr("addPlaceholder")} aria-label={tr("addEmail")} aria-invalid={invalid}
              onChange={(e) => { setDraft(e.target.value); setInvalid(false); }}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } if (e.key === "Escape") { e.preventDefault(); setAdding(false); setDraft(""); setInvalid(false); } }}
              className={cn("h-6 w-56 rounded-full border px-2.5 text-xs focus-visible:outline-none", invalid ? "border-destructive" : "border-primary")} data-testid={`input-add-${row.id}`} />
          ) : (
            <button type="button" onClick={() => setAdding(true)} className="inline-flex items-center gap-0.5 rounded-full border border-dashed px-2.5 py-0.5 text-xs text-muted-foreground hover:border-primary hover:text-foreground"
              data-testid={`button-add-${row.id}`}><Plus aria-hidden className="h-3 w-3" />{tr("add")}</button>
          ))}
        </div>
        {invalid && <p className="mt-1 text-[11px] text-destructive" data-testid={`error-add-${row.id}`}>{tr("invalidEmail")}</p>}
        {dirty && editable && (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground" data-testid={`save-${row.id}`}>
            <label className="flex items-center gap-1.5">
              <Checkbox checked={saveChoice} onCheckedChange={(v) => onSaveChoice(v === true)} data-testid={`checkbox-save-${row.id}`} />
              {tr("saveTo", { name: billName })}
            </label>
            <span>{saveChoice ? tr("saveNext") : tr("thisOnly")}</span>
            {saveChoice && (
              <button type="button" onClick={onSaveNow} disabled={save?.state === "saving" || running || !to.length}
                className="font-medium text-primary hover:underline disabled:opacity-50" data-testid={`button-save-now-${row.id}`}>
                {save?.state === "saving" ? t("invoiceCenter.saving") : tr("saveNow")}
              </button>
            )}
          </div>
        )}
        {save?.state === "saved" && <p className="mt-1 text-[11px] text-[hsl(var(--success))]" data-testid={`text-saved-${row.id}`}>{tr("savedTo", { name: billName })}</p>}
        {saveChoice && save?.state === "error" && <p role="alert" className="mt-1 text-[11px] text-destructive" data-testid={`error-save-${row.id}`}>{tr("saveFailed", { message: save.message })}</p>}
      </td>
      <td className="px-3 py-2.5">
        <StatusCell row={row} status={status} outcome={outcome} lang={lang} />
        {status === "failed" && (outcome?.message || row.lastError) && (
          <div className="mt-1 max-w-[260px] text-[11px] text-destructive" role="alert" data-testid={`error-send-${row.id}`}>
            {outcome?.message ?? lastErrorText(row.lastError!, t)}
            {outcome?.lock && <span className="block text-muted-foreground" data-testid={`text-send-locked-${row.id}`}>{tr("lockedNote")}</span>}
            {retryable && <Button size="sm" variant="outline" className="ml-0 mt-1 h-6 px-2 text-[11px]" disabled={running} onClick={onRetry} data-testid={`button-retry-send-${row.id}`}>
              <RotateCw className="mr-1 h-3 w-3" />{t("invoiceCenter.retry")}
            </Button>}
          </div>
        )}
        {status === "blocked" && row.lastError && <p className="mt-1 max-w-[240px] text-[11px] text-muted-foreground">{lastErrorText(row.lastError, t)}</p>}
      </td>
      <td className="px-3 py-2.5 text-right">
        <Button size="sm" variant="outline" className="h-7" onClick={onPreview} data-testid={`button-preview-${row.id}`}>{tr("preview")}</Button>
      </td>
    </tr>
  );
}

function PreviewDrawer({ row, companyId, userId, to, lang, sent, running, canSend, same, testTo, setTestTo, testing, onClose, onTest, onSend }: {
  row: MonthlySendListRow | null; companyId: string; userId: string; to: string[]; lang: string; sent: boolean; running: boolean; canSend: boolean; same: (c: string) => boolean;
  testTo: string; setTestTo: (v: string) => void; testing: boolean; onClose: () => void; onTest: (id: string) => void; onSend: (r: MonthlySendListRow) => void;
}) {
  const { t } = useTranslation();
  const tr = (k: string, o?: Record<string, unknown>) => t(`invoiceCenter.monthly.review.${k}`, o ?? {}) as string;
  const { toast } = useToast();
  const [pdfBusy, setPdfBusy] = useState(false);
  const preview = useQuery<InvoiceSendPreviewDto & { preview?: string }>({
    queryKey: [INVOICES_API, companyId, userId, "send-preview", row?.id ?? ""],
    queryFn: ({ signal }) => invoiceGet(`${INVOICES_API}/${encodeURIComponent(row!.id)}/send-preview`, companyId, signal),
    enabled: !!row, staleTime: 0, retry: false,
  });
  const p = preview.data;
  // Fresh preview wins over the list: state may have changed since it loaded.
  const freshSent = p?.history.find((h) => h.status === "sent") ?? null;
  const freshBlocked = p?.blocked ?? null;
  const isSent = sent || !!freshSent;
  const sentAt = row?.lastSentAt ?? freshSent?.sentAt ?? null;
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  async function openPdf() {
    if (!row || !alive.current || !same(companyId)) return;
    const captured = companyId; const id = row.id;
    const live = () => alive.current && same(captured);
    setPdfBusy(true);
    try {
      const res = await apiRequest("GET", `${INVOICES_API}/${encodeURIComponent(id)}/pdf`, undefined, { headers: companyHeaders(captured) });
      const blob = await res.blob();
      if (!live()) return;
      const url = URL.createObjectURL(blob.type === "application/pdf" ? blob : new Blob([blob], { type: "application/pdf" }));
      window.open(url, "_blank", "noopener");
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      if (live()) toast({ title: tr("pdfFailed"), description: invoiceErrorMessage(e, t), variant: "destructive" });
    } finally { if (alive.current) setPdfBusy(false); }
  }
  const testValid = !!parseTestRecipients(testTo);

  return (
    <Sheet open={!!row} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent side="right" className="flex w-[680px] max-w-[96vw] flex-col gap-0 p-0 sm:max-w-[680px]" data-testid="drawer-send-preview">
        <div className="border-b px-5 py-4 pr-12">
          <SheetTitle className="text-base font-semibold leading-snug" data-testid="text-preview-subject">
            {p ? p.subject : row ? row.number : ""}
          </SheetTitle>
          <SheetDescription className="text-xs" data-testid="text-preview-preheader">{p?.preview ?? (preview.isLoading ? tr("loadingPreview") : "")}</SheetDescription>
          <dl className="mt-3 grid grid-cols-[64px_1fr] gap-x-3 gap-y-1.5 text-sm">
            <dt className="text-muted-foreground">{tr("from")}</dt>
            <dd data-testid="text-preview-from">{p ? (p.sender ?? tr("noSender")) : <Skeleton className="h-4 w-60" />}</dd>
            <dt className="text-muted-foreground">{tr("to")}</dt>
            <dd className="flex flex-wrap gap-1.5" data-testid="text-preview-to">
              {to.length ? to.map((e) => <span key={e} className="rounded-full border bg-muted/40 px-2.5 py-0.5 text-xs">{e}</span>)
                : <span className="text-destructive">{tr("noBillingEmail")}</span>}
            </dd>
          </dl>
          <div className="mt-3 flex items-center gap-3 rounded-md border bg-muted/30 px-3 py-2">
            <FileText aria-hidden className="h-6 w-6 shrink-0 text-[hsl(var(--rail-active-icon))]" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{tr("attachment")}</p>
              <p className="truncate text-xs text-muted-foreground" data-testid="text-preview-attachment">{p?.attachment.filename ?? ""}</p>
            </div>
            <Button size="sm" variant="outline" disabled={pdfBusy || !row} onClick={() => void openPdf()} data-testid="button-open-pdf">{tr("openPdf")}</Button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-auto bg-muted/40">
          {preview.isError ? (
            <div role="alert" className="m-4 flex flex-wrap items-center gap-3 rounded-md border bg-card px-4 py-3 text-sm" data-testid="error-preview">
              <span className="text-destructive">{invoiceErrorMessage(preview.error, t)}</span>
              <Button size="sm" variant="outline" onClick={() => void preview.refetch()}>{t("invoiceCenter.retry")}</Button>
            </div>
          ) : p ? (
            <iframe title={tr("emailFrame")} sandbox="" srcDoc={p.html} className="h-full min-h-[720px] w-full border-0 bg-transparent" data-testid="frame-preview" />
          ) : <div className="space-y-3 p-6"><Skeleton className="h-10 w-full" /><Skeleton className="h-64 w-full" /><Skeleton className="h-40 w-full" /></div>}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t px-5 py-3">
          <span className="mr-auto text-xs text-muted-foreground" data-testid="text-preview-state">
            {isSent ? tr("alreadySentOn", { date: sentAt ? formatDenver(sentAt, lang, false) : "" })
              : freshBlocked ? tr(`blocked.${freshBlocked}`, { defaultValue: tr("blocked.other") }) : ""}
          </span>
          <input value={testTo} onChange={(e) => setTestTo(e.target.value)} aria-label={tr("testTo")}
            className="h-8 w-52 rounded-md border bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid="input-drawer-test-to" />
          <Button size="sm" variant="outline" disabled={!row || !testValid || testing} onClick={() => row && onTest(row.id)} data-testid="button-drawer-test">
            <Mail className="mr-1 h-3.5 w-3.5" />{testing ? tr("testSending") : tr("sendTest")}
          </Button>
          <Button size="sm" disabled={!row || !p || isSent || !!freshBlocked || !canSend || running} onClick={() => row && onSend(row)} data-testid="button-drawer-send">
            <Send className="mr-1 h-3.5 w-3.5" />{tr("sendToCustomer")}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** Persisted lastError may be a known send code or plain server text. */
function lastErrorText(err: string, t: (k: string, o?: Record<string, unknown>) => string): string {
  return /^[A-Z][A-Z0-9_]+$/.test(err) ? (t(`invoiceCenter.errors.send.${err}`, { defaultValue: "" }) || t("invoiceCenter.errors.send.INVOICE_EMAIL_FAILED")) : err;
}
