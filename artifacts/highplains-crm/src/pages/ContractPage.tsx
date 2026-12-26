import { SnowTriggerDepthInputs, SnowTriggerDepthDisplay } from "@/components/contracts/SnowTriggerDepths";
import { useRecordRecent } from "@/hooks/useRecordRecent";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Redirect, useLocation, useParams } from "wouter";
import { AlertTriangle, ChevronDown, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/hooks/use-auth";
import { useCustomerActivation, type ActivationResponse } from "@/components/customerWizard/CustomerActivationDialog";
import { SeasonDocuments } from "@/components/contracts/SeasonDocuments";
import { NotRenewingDialog } from "@/components/contracts/NotRenewingDialog";
import { RestorePatternPayments } from "@/components/contracts/RestorePatternPayments";
import { EndEarlyDialog, type EndEarlyTarget } from "@/components/contracts/EndEarlyDialog";
import { RestoreWorkedDialog, DeleteSeasonDialog, type SeasonLifecycleTarget } from "@/components/contracts/SeasonLifecycleDialogs";
import { INTEGRITY_API, findingsForTerm, useContractIntegrity } from "@/components/contracts/contractIntegrity";
import { BillingSection, type BillingFocus } from "@/components/contracts/BillingSection";
import { ChargeDialog, type ChargeTarget } from "@/components/contracts/ChargeDialog";
import { projectBilling } from "@/components/contracts/billingProjection";
import { SeasonSelector } from "@/components/contracts/SeasonSelector";
import { BAND, BAND_ARCHIVED, BAND_ARCHIVED_EDGE, BAND_CSS, BAND_HATCH, TONE, lineEdge, lineTone } from "@/components/contracts/contractTone";
import { cents2, monthText } from "@/components/contracts/BillingSection";
import { MergeSeparateDialog } from "@/components/contracts/MergeSeparateDialog";
import { PastSeasonCorrectionDialog, correctionHeaders, type SeasonCorrection } from "@/components/contracts/PastSeasonCorrection";
import { NonRenewalChip } from "@/components/contracts/NonRenewalChip";
import { isNotRenewing, NON_RENEWAL_LABELS } from "@shared/contractCatalog";
import { Button } from "@/components/ui/button";
import { ContractedServicesPdfButton } from "@/components/contracts/ContractedServicesPdfButton";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { guardLinkClick, unsavedGuard } from "@/lib/unsavedGuard";
import { LineBadge, RenewalChip, ReviewChip, StateChip, StatusPill, amberBox } from "@/components/contracts/ContractBadges";
import { ContractUploadButton, TERM_UPLOAD_OPTIONS } from "@/components/contracts/ContractUploadButton";
import { RatesEditor, ratesFingerprint, ratesPayload, rateProblems, toRateRows } from "@/components/contracts/RatesEditor";
import type { RateRow } from "@/components/contracts/RatesEditor";
import { ScopeEditor, buildScopeRows, scopePayload, scopeProblems } from "@/components/contracts/ScopeEditor";
import { useScopeCalendar } from "@/hooks/useScopeCalendar";
import { ScopeCalendarState } from "@/components/contracts/ScopeCalendarState";
import type { ScopeRow } from "@/components/contracts/ScopeEditor";
import { centsToInput } from "@/components/contracts/rateCardUtils";
import { buildFieldPatch, saveSections } from "@/components/contracts/contractSave";
import type { FieldDraft } from "@/components/contracts/contractSave";
import { PaymentEditor } from "@/components/contracts/PaymentEditor";
import { RenewDialog } from "@/components/contracts/RenewDialog";
import { ExplicitScheduleEditor, ScheduleModeToggle, monthLabel } from "@/components/contracts/ExplicitScheduleEditor";
import { explicitFingerprint, explicitFromBilling, explicitFromLines, explicitPayload, explicitProblems } from "@/components/contracts/explicitSchedule";
import type { ExplicitDraft } from "@/components/contracts/explicitSchedule";
import { SNOW_LINE, lineProblems, lineSum, linesFromBilling, linesFromPayments, paymentsFingerprint, paymentsPayload, startMonthOf } from "@/components/contracts/paymentDraft";
import type { PaymentLine } from "@/components/contracts/paymentDraft";
import { coloradoToday, dateOnly, errorStatus, errorText, money } from "@/components/contracts/contractFormat";
import { itemState, stateReasonText } from "@/components/contracts/contractAttention";
import { invalidateContractQueries } from "@/components/contracts/AttentionWidgets";
import { isLaterYear, termForm, termLine } from "@/components/contracts/contractTypes";
import type { ContractDetail, DetailTerm } from "@/components/contracts/contractTypes";
import {
  DetailsList, HistoryList, PANEL_LABEL, Panel, PanelEditBar, ContractStandardRates, RatesSummary, ScopeSummary, Tile,
  coverageContext, daysUntil, feeSummary, resolveTermHash,
} from "@/components/contracts/ContractWidgets";
import type { EditPanel } from "@/components/contracts/ContractWidgets";

const LIST_KEY = "/api/contract-center/contracts";
const MOVE_LABEL: Record<string, string> = { draft: "Back to draft", sent: "Mark sent", signed: "Mark signed", lost: "Mark lost", cancelled: "Cancel contract" };
const FIELD_INPUTS: { key: keyof FieldDraft; label: string }[] = [
  { key: "seasonLabel", label: "Season" }, { key: "startDate", label: "Start date" }, { key: "endDate", label: "End date" },
  { key: "legalName", label: "Legal name" }, { key: "managingAgentName", label: "Managing agent" }, { key: "projectContact", label: "Project contact" },
  { key: "contactPhone", label: "Contact phone" }, { key: "contactEmail", label: "Contact email" }, { key: "projectAddress", label: "Project address" },
  { key: "po", label: "PO" }, { key: "notes", label: "Notes" },
];
/** Keys each panel may write through PATCH; anything else in the draft is never sent from that panel. */
const PANEL_FIELD_KEYS: Record<"billing" | "details", (keyof FieldDraft)[]> = {
  billing: ["snowPricing", "flatInput"],
  details: [...FIELD_INPUTS.map(i => i.key), "snowTriggers", "snowWalksInches", "snowDrivesInches"],
};
type Pending = { kind: "term"; id: string } | { kind: "leave"; href: string } | { kind: "panel"; to: EditPanel } | { kind: "renew" } | { kind: "cancel" } | { kind: "done" } | null;

const priceText = (d: ContractDetail, t: DetailTerm) =>
  termLine(t, d.line) === "snow" ? (t.snowPricing === "flat_rate" ? `Flat snow ${money(t.snowFlatPriceCents)}` : "T&M")
    : t.annualPriceCents != null ? money(t.annualPriceCents) : "T&M";
const pick = (f: FieldDraft, keys: (keyof FieldDraft)[]) =>
  Object.fromEntries(Object.entries(f).filter(([k]) => keys.includes(k as keyof FieldDraft))) as FieldDraft;

function MenuItem({ label, help, onClick, disabled, testId, expanded }: { label: string; help: string; onClick: () => void; disabled?: boolean; testId: string; expanded?: boolean }) {
  return (
    <button type="button" role="menuitem" disabled={disabled} aria-expanded={expanded} onClick={onClick} data-testid={testId}
      className="w-full rounded-md px-2.5 py-2 text-left outline-none transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-primary/50 disabled:pointer-events-none disabled:opacity-50">
      <b className="block text-sm font-semibold">{label}</b>
      <small className="block text-xs text-muted-foreground">{help}</small>
    </button>
  );
}

export function ContractView({ detail, initialHash }: { detail: ContractDetail; initialHash: string }) {
  const { user } = useAuth();
  const activation = useCustomerActivation();
  const calendar = useScopeCalendar();
  const { t: translate, i18n } = useTranslation();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const termIds = detail.terms.map(t => t.id);
  const defaultId = detail.currentTermId ?? detail.terms[detail.terms.length - 1]?.id;
  const [selectedId, setSelectedId] = useState(() => resolveTermHash(initialHash, termIds) ?? defaultId);
  const term = detail.terms.find(t => t.id === selectedId) ?? detail.terms[detail.terms.length - 1];
  const ordinaryEditable = !!term && term.editable === true;
  const [correction, setCorrection] = useState<SeasonCorrection | null>(null);
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const correcting = !!correction && correction.termId === term?.id && correction.companyId === user?.activeCompanyId;
  const editable = ordinaryEditable || correcting;
  const canCorrect = !!detail.canCorrectPastSeasons && !!term && ["signed", "active", "renewed"].includes(term.status)
    && term.endDate < (detail.companyDay ?? coloradoToday());
  const [editingPanel, setEditingPanel] = useState<EditPanel | null>(null);
  const [fields, setFields] = useState<FieldDraft | null>(null);
  const [scope, setScope] = useState<ScopeRow[] | null>(null);
  const [rates, setRates] = useState<RateRow[] | null>(null);
  const [payments, setPayments] = useState<PaymentLine[] | null>(null);
  const [schedMode, setSchedMode] = useState<"pattern" | "explicit" | null>(null);
  const [explicit, setExplicit] = useState<ExplicitDraft | null>(null);
  const [renewOpen, setRenewOpen] = useState(false);
  const [nonRenewalOpen, setNonRenewalOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [undoBusy, setUndoBusy] = useState(false);
  const [pending, setPending] = useState<Pending>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const actionsRef = useRef<HTMLDivElement>(null);
  const [confirmMove, setConfirmMove] = useState<string | null>(null);
  const [moveBusy, setMoveBusy] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [signPrompt, setSignPrompt] = useState(false);
  const [endEarly, setEndEarly] = useState<EndEarlyTarget | null>(null);
  const [undoEndBusy, setUndoEndBusy] = useState(false);
  const [restoreWorked, setRestoreWorked] = useState<SeasonLifecycleTarget | null>(null);
  const [deleteSeasonTarget, setDeleteSeasonTarget] = useState<SeasonLifecycleTarget | null>(null);
  const isAdmin = user?.activeRole === "admin";
  const owner = isAdmin || user?.activeRole === "office";
  // CI2: Billing section open/closed, remembered per user in this browser.
  const openKey = `hp:contract-billing-open:${user?.id ?? "anon"}`;
  const hashMonth = (h: string) => /^#billing-(\d{4}-\d{2})/.exec(h)?.[1] ?? null;
  const [billingOpen, setBillingOpen] = useState(() => {
    if (hashMonth(initialHash)) return true;
    try { return window.localStorage.getItem(openKey) === "1"; } catch { return false; }
  });
  const setBillingOpenStored = (v: boolean) => { setBillingOpen(v); try { window.localStorage.setItem(openKey, v ? "1" : "0"); } catch { /* storage unavailable */ } };
  const [billingFocus, setBillingFocus] = useState<BillingFocus | null>(() => { const m = hashMonth(initialHash); return m ? { key: m, n: 0 } : null; });
  const [charge, setCharge] = useState<ChargeTarget | null>(null);
  useEffect(() => {
    const onHash = () => { const m = hashMonth(window.location.hash); if (m) { setBillingOpen(true); setBillingFocus({ key: m, n: Date.now() }); } };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const integrity = useContractIntegrity(user?.activeCompanyId, user?.id, owner);

  const seasonLine = termLine(term, detail.line);
  const seasonForm = termForm(term, detail.form);
  const scopeBase = useMemo(() => (term ? buildScopeRows(term.scope, seasonLine, calendar.entries ?? []) : []), [term, seasonLine, calendar.entries]);
  const ratesBase = useMemo(() => (term ? toRateRows(term.rates) : []), [term]);
  // CI1: pattern editor uses the stored full pattern, else ALL stored rows (legacy outside rows carry the annual pattern).
  // Only the explicit editor drops excluded outside-season rows.
  const billableMonths = useMemo(() => (term ? term.billingMonths.filter(b => !b.excludedFromBilling) : []), [term]);
  const paymentsBase = useMemo(() => (term ? (term.paymentPattern?.length ? linesFromPayments(term.paymentPattern) : linesFromBilling(term.billingMonths)) : []), [term]);
  const paymentRows = payments ?? paymentsBase;
  const scopeRows = scope ?? scopeBase;
  const rateRows = rates ?? ratesBase;
  const storedMode = term?.paymentSchedule ?? "pattern";
  const mode = schedMode ?? storedMode;
  const explicitBase = useMemo(() => (term ? explicitFromBilling(billableMonths, term.startDate) : null), [term, billableMonths]);
  const explicitRowsDraft = explicit ?? explicitBase;
  const billingProjection = useMemo(() => projectBilling(term ?? { startDate: "1970-01-01", endDate: "1970-01-31", billingMonths: [] }, detail.companyDay ?? coloradoToday()), [term, detail.companyDay]);
  const tmOnly = !!term && termLine(term, detail.line) === "snow" && term.snowPricing !== "flat_rate";
  const paymentsDirty = editingPanel === "billing" && (mode !== storedMode || (mode === "pattern"
    ? !!payments && paymentsFingerprint(payments) !== paymentsFingerprint(paymentsBase)
    : !!explicit && !!explicitBase && (explicitFingerprint(explicit) !== explicitFingerprint(explicitBase) || explicit.allowPreStart)));
  const scopeDirty = editingPanel === "scope" && (scopeBase.some(r => r.implicitDefault) ||
    !!scope && JSON.stringify(scope) !== JSON.stringify(scopeBase));
  const ratesDirty = editingPanel === "rates" && !!rates && ratesFingerprint(rates) !== ratesFingerprint(ratesBase);
  // Only the open panel's own field keys are ever patched.
  const panelFields = useMemo(() => (fields && (editingPanel === "billing" || editingPanel === "details") ? pick(fields, PANEL_FIELD_KEYS[editingPanel]) : null), [fields, editingPanel]);
  const fieldBuild = useMemo(() => {
    if (!term || !panelFields) return { patch: {} as Record<string, unknown>, problems: [] as string[] };
    const b = buildFieldPatch(panelFields, term);
    // Details never touches snow pricing; drop the implicit flat-price clear it may add.
    if (editingPanel === "details") { delete b.patch.snowPricing; delete b.patch.snowFlatPriceCents; }
    return b;
  }, [panelFields, term, editingPanel]);
  const fieldPatch = fieldBuild.patch;
  const fieldsDirty = Object.keys(fieldPatch).length > 0 || fieldBuild.problems.length > 0;
  const dirty = !!editingPanel && (scopeDirty || ratesDirty || fieldsDirty || paymentsDirty);

  const termKey = term?.id;
  // CI3: current season and archived/next look.
  const currentTerm = detail.terms.find(t => t.id === detail.currentTermId);
  const isCurrent = !!currentTerm && term?.id === currentTerm.id;
  const upcoming = !isCurrent && !!term && (term.startDate > (detail.companyDay ?? coloradoToday()) || ["draft", "sent"].includes(term.status)
    || (!!currentTerm && term.startDate > currentTerm.startDate));
  const archived = !isCurrent && !upcoming;
  useEffect(() => {
    if (!actionsOpen) return;
    const close = (e: MouseEvent) => { if (!actionsRef.current?.contains(e.target as Node)) { setActionsOpen(false); setMenuOpen(false); } };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setActionsOpen(false); setMenuOpen(false); } };
    document.addEventListener("mousedown", close); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [actionsOpen]);
  useEffect(() => {
    setActionsOpen(false);
    setCorrection(null); setCorrectionOpen(false);
    setEditingPanel(null); setFields(null); setScope(null); setRates(null); setPayments(null); setErrors({});
    setSignPrompt(false); setConfirmMove(null); setMenuOpen(false); setCharge(null);
  }, [termKey]);
  useEffect(() => {
    if (!dirty) return;
    document.addEventListener("click", guardLinkClick as never, true);
    return () => document.removeEventListener("click", guardLinkClick as never, true);
  }, [dirty]);
  useEffect(() => { unsavedGuard.setDirty(dirty); }, [dirty]);
  useEffect(() => () => unsavedGuard.setDirty(false), []);
  const sidebarPending = useSyncExternalStore(unsavedGuard.subscribe, unsavedGuard.getPending, () => null);
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
  const selectedRef = useRef(term?.id); selectedRef.current = term?.id;
  const detailRef = useRef(detail); detailRef.current = detail;
  const path = useRef(typeof window !== "undefined" ? window.location.pathname : "");
  useEffect(() => {
    const scrollScope = () => requestAnimationFrame(() => document.querySelector('[data-testid="panel-scope"]')?.scrollIntoView?.({ block: "start" }));
    if (initialHash.endsWith("-scope")) scrollScope();
    const onHash = () => {
      if (window.location.hash.endsWith("-scope") && !dirtyRef.current) scrollScope();
      const id = resolveTermHash(window.location.hash, detailRef.current.terms.map(t => t.id));
      if (!id || id === selectedRef.current) return;
      if (dirtyRef.current) {
        history.replaceState(null, "", `#term-${selectedRef.current}`);
        setPending({ kind: "term", id });
      } else setSelectedId(id);
    };
    const onPop = () => {
      if (window.location.pathname !== path.current && dirtyRef.current) {
        const target = window.location.pathname;
        history.pushState(null, "", path.current + `#term-${selectedRef.current}`);
        setPending({ kind: "leave", href: target });
      }
    };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("popstate", onPop);
    return () => { window.removeEventListener("hashchange", onHash); window.removeEventListener("popstate", onPop); };
  }, []);
  // Keep the URL hash exact for the displayed term (legacy suffixes are normalised away).
  useEffect(() => {
    if (term && window.location.hash !== `#term-${term.id}`) history.replaceState(null, "", `#term-${term.id}`);
  }, [term]);

  function resetEdits() { setEditingPanel(null); setFields(null); setScope(null); setRates(null); setPayments(null); setSchedMode(null); setExplicit(null); setErrors({}); }
  function openPanel(p: EditPanel) {
    if (editingPanel === p) return;
    if (dirty) return setPending({ kind: "panel", to: p });
    resetEdits(); setSignPrompt(false); setEditingPanel(p);
  }
  function selectTerm(id: string) {
    if (id === term?.id) return;
    if (dirty) return setPending({ kind: "term", id });
    resetEdits(); setSignPrompt(false); setConfirmMove(null); setMenuOpen(false); setActionsOpen(false);
    window.location.hash = `term-${id}`;
    setSelectedId(id);
  }
  const bar = pending ?? (sidebarPending ? { kind: "leave" as const, href: sidebarPending } : null);
  function proceed(p: Pending) {
    setPending(null); unsavedGuard.setDirty(false); unsavedGuard.clearPending();
    if (p?.kind === "term") { window.location.hash = `term-${p.id}`; setSelectedId(p.id); }
    if (p?.kind === "leave") navigate(p.href);
    if (p?.kind === "panel") setEditingPanel(p.to);
    if (p?.kind === "renew") setRenewOpen(true);
  }
  function discard() { const p = bar; resetEdits(); if (p?.kind !== "panel") setCorrection(null); proceed(p); }
  async function saveThenProceed() {
    const p = bar;
    if (await save()) { resetEdits(); proceed(p); }
  }
  const keepEditing = () => { setPending(null); unsavedGuard.clearPending(); };

  const refresh = async () => { await qc.invalidateQueries({ queryKey: [LIST_KEY] }); await qc.invalidateQueries({ queryKey: ["/api/contract-center/attention"] });
    await qc.invalidateQueries({ queryKey: [INTEGRITY_API] });
    await qc.invalidateQueries({ predicate: query => String(query.queryKey[0]).includes("revenue") }); };
  const api = async (method: string, url: string, body?: unknown) => (await apiRequest(method, url, body,
    { headers: { "X-Company-Id": user!.activeCompanyId, ...correctionHeaders(correction, user!.activeCompanyId, term?.id, method, url) } })).json();

  /** Saves the open panel only. Resolves true when everything it owned was saved. */
  async function save(): Promise<boolean> {
    if (!term || !editingPanel) return true;
    const panel = editingPanel;
    if (panel === "scope" && seasonLine !== "snow" && !calendar.entries) {
      setErrors({ validation: translate(calendar.isError ? "sc22.calendarError" : "sc22.calendarLoading") }); return false;
    }
    if (!dirty) { resetEdits(); setCorrection(null); return true; }
    const billing = panel === "billing";
    const effFlat = seasonLine !== "landscape" && (fields?.snowPricing ?? term.snowPricing) === "flat_rate";
    const problems = [
      ...(fieldsDirty ? fieldBuild.problems : []), ...(scopeDirty ? scopeProblems(scopeRows) : []),
      ...(ratesDirty ? rateProblems(rateRows) : []), ...(billing ? (mode === "explicit" && explicitRowsDraft
        ? explicitProblems(explicitRowsDraft, term.startDate, term.endDate, translate, monthLabel)
        : lineProblems(paymentRows, effFlat)) : []),
    ];
    if (problems.length) { setErrors({ validation: problems.join("; ") }); return false; }
    setSaving(true); setErrors({});
    const base = `/api/contract-center/terms/${term.id}`;
    // Flat snow price follows the Snow payment line's yearly total, and only from the Billing panel.
    const snowLineNow = paymentRows.find(l => l.name.trim() === SNOW_LINE);
    const derivedPrice: Record<string, number> = billing && effFlat && snowLineNow
      && lineSum(snowLineNow) !== term.snowFlatPriceCents ? { snowFlatPriceCents: lineSum(snowLineNow) } : {};
    const sections = [
      ...(fieldsDirty ? [{ name: "fields", run: () => api("PATCH", base, { ...fieldPatch, ...derivedPrice }) }]
        : Object.keys(derivedPrice).length ? [{ name: "snowprice", run: () => api("PATCH", base, derivedPrice) }] : []),
      ...(scopeDirty ? [{ name: "scope", run: () => api("PUT", `${base}/scope`, scopePayload(scopeRows)) }] : []),
      ...(paymentsDirty ? [{ name: "payments", run: () => api("PUT", `${base}/payments`, mode === "explicit" && explicitRowsDraft
        ? explicitPayload(explicitRowsDraft, term.startDate)
        : paymentsPayload(tmOnly ? paymentRows.filter(l => l.fee) : paymentRows)) }] : []),
      ...(ratesDirty ? [{ name: "rates", run: () => api("PUT", `${base}/rates`, ratesPayload(rateRows)) }] : []),
    ];
    const { ok, failures } = await saveSections(sections);
    await refresh();
    if (ok.includes("fields")) setFields(null);
    if (ok.includes("scope")) setScope(null);
    if (ok.includes("rates")) setRates(null);
    if (ok.includes("payments")) { setPayments(null); setSchedMode(null); setExplicit(null); }
    setSaving(false);
    if (Object.keys(failures).length) {
      setErrors(failures);
      toast({ title: "Some changes were not saved", description: Object.entries(failures).map(([k, v]) => `${k}: ${v}`).join("; "), variant: "destructive" });
      return false;
    }
    setEditingPanel(null); setCorrection(null); toast({ title: `${PANEL_LABEL[panel]} saved` });
    return true;
  }

  async function markReviewed() {
    if (!term) return;
    try { await api("PATCH", `/api/contract-center/terms/${term.id}`, { needsReview: false }); await refresh(); setErrors({}); }
    catch (e) { setErrors({ review: errorText(e) }); }
  }
  async function changeStatus(to: string) {
    if (!term) return;
    setMoveBusy(true);
    try {
      await api("POST", `/api/contract-center/terms/${term.id}/status`, { to });
      if (term.bidTicketId) {
        void qc.invalidateQueries({ queryKey: ["/api/tickets", term.bidTicketId] });
        void qc.invalidateQueries({ queryKey: ["/api/bids/board"] });
      }
      await refresh(); setErrors({}); setConfirmMove(null); setMenuOpen(false); setSignPrompt(false);
    }
    catch (e) { setErrors({ status: errorText(e) }); }
    finally { setMoveBusy(false); }
  }

  if (!term) return <div className="text-sm text-muted-foreground" data-testid="empty-terms">This contract has no seasons yet.</div>;
  const laterYear = isLaterYear(term);
  const set = term.renewalSet;
  const signedSetOwner = !laterYear && (set?.length ?? 0) > 1 && detail.terms.some(t =>
    t.renewalSet?.firstTermId === term.id && ["signed", "active"].includes(t.status));
  const moves = (ordinaryEditable || signedSetOwner) && !laterYear ? term.allowedMoves ?? [] : [];
  const coveredSigned = term.coveredBy?.find(d => d.kind === "signed");
  const source = detail.terms.find(t => t.id === detail.renewalSourceId);
  const marked = detail.notRenewing || isNotRenewing(source);
  // CI3: one context primary action. Renew only when renewal is actually due on the current season.
  const contextRenew = !marked && !term.endedEarlyOn && !isNotRenewing(term) && !!detail.renewalDue && term.id === detail.currentTermId;
  const contextSign = !contextRenew && term.status === "sent" && moves.includes("signed");
  const undoNonRenewal = async () => {
    if (!source || undoBusy || dirty) return;
    setUndoBusy(true);
    try {
      const result = await (await apiRequest("DELETE", `/api/contract-center/terms/${source.id}/non-renewal`)).json();
      await qc.invalidateQueries({ predicate: query => {
        const key = String(query.queryKey[0]);
        return key.includes("contract-center") || key.includes("customer") || key.includes("dashboard") || key.includes("section") || key.includes("action") || key.includes("tickets") || key.includes("rfp");
      } });
      if (result.customerStillInactive) toast({ title: translate("nonRenewal.undoInactive") });
    } catch (error) { toast({ title: errorText(error), variant: "destructive" }); }
    finally { setUndoBusy(false); }
  };
  const undoEndEarly = async () => {
    if (!term || undoEndBusy || dirty) return;
    const captured = user!.activeCompanyId;
    setUndoEndBusy(true);
    try {
      await apiRequest("DELETE", `/api/contract-center/terms/${term.id}/end-early`, undefined, { headers: { "X-Company-Id": captured } });
      await invalidateContractQueries(qc);
      toast({ title: translate("endEarly.undone") });
    } catch (error) { toast({ title: errorText(error), variant: "destructive" }); }
    finally { setUndoEndBusy(false); }
  };
  const showEndEarly = owner && !!term.canEndEarly && !term.endedEarlyOn;
  const companyDay = detail.companyDay ?? coloradoToday();
  const showRestoreWorked = isAdmin && ["lost", "cancelled"].includes(term.status) && term.startDate <= companyDay;
  const showDeleteSeason = isAdmin && ["draft", "sent", "lost", "cancelled"].includes(term.status);
  const closedAdminActions = ["lost", "cancelled"].includes(term.status) && (showRestoreWorked || showDeleteSeason);
  const seasonActions = isCurrent
    ? ((detail.canRecordNonRenewal && !marked) || showEndEarly || moves.length > 0 || !!detail.canMergeSeparate || showRestoreWorked || showDeleteSeason)
    : closedAdminActions;
  const endedEarly = !!term.endedEarlyOn;
  const outsideRows = term.billingMonths.filter(b => b.excludedFromBilling);
  const termFindings = findingsForTerm(integrity.data, term.id);
  const preStartConflict = termFindings.some(i => i.kind === "schedule_conflict" && i.warning);
  const reasonLabel = (r: string | null | undefined) => r ? (NON_RENEWAL_LABELS[i18n.language?.startsWith("es") ? "es" : "en"][r as keyof typeof NON_RENEWAL_LABELS.en] ?? r) : "\u2014";
  const reviewItems = (term.reviewNote ?? "").split(/\n+/).map(s => s.replace(/^\s*[-*\u2022]\s*/, "").trim()).filter(Boolean);
  const snow = seasonLine !== "landscape";
  const f = fields ?? {};
  const setF = (p: FieldDraft) => setFields({ ...f, ...p });
  const fieldValue = (k: keyof FieldDraft) => (f[k] !== undefined ? f[k] : (term[k as keyof DetailTerm] as string | null | undefined)) ?? "";
  const coverage = coverageContext(term, detail.terms);
  const panelErrors = (p: EditPanel) => editingPanel === p ? Object.entries(errors).filter(([k]) => !["status", "review"].includes(k))
    .map(([k, v]) => (k === "validation" ? v : `Could not save ${k}: ${v}`)) : [];

  // At-a-glance tiles: hidden when empty.
  const later = detail.terms.filter(t => t.startDate > term.startDate).sort((a, b) => a.startDate.localeCompare(b.startDate));
  const next = later.find(t => !["lost", "cancelled"].includes(t.status));
  const feeInfo = feeSummary(term);
  const daysLeft = daysUntil(term.endDate);
  const renewalSigned = later.some(t => ["signed", "active", "renewed"].includes(t.status));
  const renewalDueHere = !!detail.renewalDue && term.id === detail.currentTermId;
  const nextBill = billingProjection.nextBill;
  const tiles = [
    term.annualPriceCents != null && <Tile key="annual" id="annual-price" label="Annual price" tone={TONE.green} value={<span data-testid="text-annual-price">{money(term.annualPriceCents)}</span>}
      sub={(feeInfo.cents > 0 || next?.annualPriceCents != null) ? <>
        {feeInfo.cents > 0 && <span data-testid="text-header-fees" title={feeInfo.names.join(", ")}>{translate("ci3.feesSub", { amount: money(feeInfo.cents) })}</span>}
        {feeInfo.cents > 0 && next?.annualPriceCents != null && " \u00b7 "}
        {next?.annualPriceCents != null && `${next.seasonLabel}: ${money(next.annualPriceCents)}${term.annualPriceCents > 0 ? ` (${(((next.annualPriceCents - term.annualPriceCents) / term.annualPriceCents) * 100).toFixed(1).replace("-", "\u2212")}%)` : ""}`}
      </> : undefined} />,
    (term.durationMonths ?? 0) > 12 && term.contractTotalCents != null && <Tile key="total" id="contract-total" label={translate("contractFees.contractTotal")} tone={TONE.green}
      value={<span data-testid="text-contract-total">{money(term.contractTotalCents)}</span>}
      sub={<span data-testid="text-contract-duration">{translate("contractFees.months", { count: term.durationMonths })}</span>} />,
    nextBill && nextBill.totalCents > 0 && <Tile key="next-bill" id="next-bill" label={translate("ci3.nextBill", { month: monthText(nextBill.key, i18n.language) })} tone={TONE.green}
      value={<span data-testid="text-next-bill-tile">{cents2(nextBill.totalCents)}</span>}
      sub={billingProjection.lines.filter(l => (nextBill.amounts[l.name] ?? 0) > 0).map(l => l.name).join(" + ")} />,
    term.endDate && <Tile key="ends" id="season-ends" label="Season ends" tone={renewalDueHere ? TONE.amber : TONE.grey} value={dateOnly(term.endDate)}
      sub={[daysLeft >= 0 ? `${daysLeft} day${daysLeft === 1 ? "" : "s"} left` : "Ended",
        isNotRenewing(term) ? translate("nonRenewal.notRenewing") : renewalSigned ? "renewal already signed" : renewalDueHere ? "up for renewal" : null].filter(Boolean).join(" \u00b7 ")} />,
    snow && (term.snowPricing !== "flat_rate" || term.snowFlatPriceCents != null) && <Tile key="snow" id="snow" label="Snow" tone={TONE.blue} value={term.snowPricing === "flat_rate" ? `Flat ${money(term.snowFlatPriceCents)}` : "T&M"} />,
  ].filter(Boolean);

  const editProps = (p: EditPanel) => ({ editable, editing: editingPanel === p, onEdit: () => openPanel(p), editDisabled: saving });
  const editBar = (p: EditPanel, canSave: boolean) => editingPanel === p && (
    <PanelEditBar id={p} saving={saving} canSave={canSave} problems={panelErrors(p)} onSave={() => void save()}
      onCancel={() => { if (dirty) setPending({ kind: "cancel" }); else { resetEdits(); setCorrection(null); } }} />
  );
  const scopeCount = scopeBase.filter(r => r.included).length;

  return (
    <div className="space-y-5 min-w-0" data-testid="page-contract">
      <nav className="text-xs text-muted-foreground" aria-label="Breadcrumb" data-testid="breadcrumb">
        <Link href="/dashboard/contracts" className="hover:text-foreground" data-testid="link-breadcrumb-contracts">Contracts</Link>
        <span className="mx-1.5">/</span><span className="text-foreground">{detail.customer.name}</span>
      </nav>
      <style>{BAND_CSS}</style>
      <SeasonSelector detail={detail} term={term} current={currentTerm} disabled={saving} onSelect={selectTerm}
        priceText={t => { const p = priceText(detail, t); return t.annualPriceCents != null && termLine(t, detail.line) !== "snow" ? translate("ci3.perYear", { amount: p }) : p; }} />
      <header className="hp-band relative flex flex-col gap-3 overflow-visible rounded-[10px] px-4 py-4 text-white sm:flex-row sm:flex-wrap sm:items-start sm:px-[18px]"
        style={{ backgroundColor: archived || upcoming ? BAND_ARCHIVED : BAND, backgroundImage: archived ? BAND_HATCH : undefined, ["--hp-dot" as string]: `color-mix(in srgb, ${lineTone(seasonLine)} 45%, white)` }}
        data-testid="header-contract-band" data-archived={archived ? "past" : upcoming ? "next" : "current"}>
        <span aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-1 rounded-b-[10px]"
          style={{ background: archived || upcoming ? BAND_ARCHIVED_EDGE : lineEdge(seasonLine) }} data-testid="edge-contract-band" />
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight sm:text-2xl" data-testid="text-contract-customer">
              <Link href={`/dashboard/customers/${detail.customer.id}`} onClick={guardLinkClick as never} className="text-white underline-offset-4 hover:underline" data-testid="link-customer">{detail.customer.name}</Link>
            </h1>
            <LineBadge line={seasonLine} />
            <span className="text-sm text-white/85">{seasonForm === "ours" ? "Our form" : "Their form"}</span>
            {(archived || upcoming) && <span className="hp-stamp inline-block rounded-md border-2 border-white/85 px-2.5 py-0.5 text-xs font-bold tracking-wider text-white"
              data-testid="text-season-stamp">{translate(archived ? "ci3.stampPast" : "ci3.stampNext", { label: term.seasonLabel })}</span>}
          </div>
          <p className="flex flex-wrap items-center gap-2 text-sm" data-testid="text-contract-state">
            <StatusPill status={term.displayStatus} />
            {isCurrent && detail.state !== undefined && (() => {
              const st = itemState(detail);
              const stTerm = detail.terms.find(t => t.id === detail.stateTermId) ?? null;
              return <>
                <span aria-hidden className="text-white/60">{"\u00b7"}</span>
                <StateChip state={st} title={detail.stateReason} />
                <span className="text-white/85" data-testid="text-contract-state-reason">
                  {stateReasonText(translate, st, stTerm, detail.stateSince, detail.companyDay ?? coloradoToday(), detail.stateReason)}</span>
              </>;
            })()}
            {!isCurrent && <span className="text-white/85">{translate(upcoming ? "ci3.starts" : "ci3.ended", {
              date: dateOnly(upcoming ? term.startDate : term.endedEarlyOn ?? term.endDate),
            })}</span>}
            {(isCurrent ? marked : isNotRenewing(term)) ? <NonRenewalChip /> : renewalDueHere && <RenewalChip />}
            {isCurrent && detail.flags?.includes("missing_document") && <span className="rounded-full border border-white/45 bg-white/15 px-2 py-0.5 text-xs font-medium" data-testid="flag-contract-missing-document">{translate("contractAttention.noPdf")}</span>}
          </p>
          <p className="text-sm text-white/85" data-testid="text-contract-people">
            {term.legalName ? `${term.legalName} \u00b7 ` : ""}{translate("ci3.agent", { name: term.managingAgentName || "\u2014" })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
          {contextRenew && (
            <span title={detail.renewalDraftId ? "A renewal draft already exists" : undefined}>
              <Button size="sm" className="hp-pri border" disabled={!isCurrent || !!detail.renewalDraftId || saving} onClick={() => dirty ? setPending({ kind: "renew" }) : setRenewOpen(true)} data-testid="button-renew-contract">
                <RefreshCw className="w-4 h-4 mr-1" aria-hidden />Renew for next season
              </Button>
            </span>
          )}
          {contextSign && <Button size="sm" className="hp-pri border" disabled={!isCurrent || dirty || moveBusy} onClick={() => setConfirmMove("signed")} data-testid="button-context-mark-signed">
            {translate("ci3.markSigned")}</Button>}
          <ContractedServicesPdfButton customerId={detail.customer.id} termId={term.id} agreementId={detail.id} />
          <div className="relative" ref={actionsRef}>
            <Button size="sm" variant="outline" className="hp-out" disabled={(!isCurrent && !closedAdminActions) || !seasonActions || saving} aria-haspopup="menu" aria-expanded={actionsOpen}
              aria-label={translate("ci3.seasonActionsLabel")} onClick={() => { setActionsOpen(!actionsOpen); setMenuOpen(false); }} data-testid="button-season-actions">
              {translate("ci3.seasonActions")}<ChevronDown className="ml-1 h-3.5 w-3.5" aria-hidden />
            </Button>
            {actionsOpen && (
              <div role="menu" className="hp-pop absolute right-0 z-30 mt-1 flex w-[min(20rem,calc(100vw-2rem))] flex-col gap-0.5 rounded-lg border bg-popover p-1 shadow-lg" data-testid="menu-season-actions">
                {isCurrent && detail.canRecordNonRenewal && !marked && <MenuItem disabled={dirty || saving} label={translate("ci3.menu.notRenewing")} help={translate("ci3.menu.notRenewingHelp")}
                  onClick={() => { setActionsOpen(false); setNonRenewalOpen(true); }} testId="button-not-renewing" />}
                {isCurrent && showEndEarly && <MenuItem disabled={dirty || saving} label={translate("ci3.menu.endEarly")} help={translate("ci3.menu.endEarlyHelp")} testId="button-end-early"
                  onClick={() => { setActionsOpen(false); setEndEarly({ termId: term.id, seasonLabel: term.seasonLabel, startDate: term.startDate, endDate: term.endDate,
                    customerName: detail.customer.name, companyId: user!.activeCompanyId, defaultDeactivate: (detail.otherOpenLines ?? 0) === 0 }); }} />}
                {isCurrent && moves.length > 0 && <>
                  <MenuItem disabled={dirty} label={translate("ci3.menu.changeStatus")} help={translate("ci3.menu.changeStatusHelp")} expanded={menuOpen}
                    onClick={() => setMenuOpen(!menuOpen)} testId="button-status-menu" />
                  {menuOpen && (
                    <div className="ml-3 flex flex-col gap-0.5 border-l pl-2" data-testid="menu-status">
                      {moves.map(m => <Button key={m} size="sm" variant="ghost" role="menuitem" className="justify-start" onClick={() => { setConfirmMove(m); setActionsOpen(false); setMenuOpen(false); }} data-testid={`button-move-${m}`}>{MOVE_LABEL[m] ?? m}</Button>)}
                    </div>
                  )}
                </>}
                {showRestoreWorked && <MenuItem disabled={dirty || saving} label={translate("seasonLifecycle.restoreAction")} help={translate("seasonLifecycle.restoreHelp")} testId="button-restore-worked"
                  onClick={() => { setActionsOpen(false); setRestoreWorked({ termId: term.id, seasonLabel: term.seasonLabel, companyId: user!.activeCompanyId }); }} />}
                {showDeleteSeason && <MenuItem disabled={dirty || saving} label={translate("seasonLifecycle.deleteAction")} help={translate("seasonLifecycle.deleteHelp")} testId="button-delete-season"
                  onClick={() => { setActionsOpen(false); setDeleteSeasonTarget({ termId: term.id, seasonLabel: term.seasonLabel, companyId: user!.activeCompanyId }); }} />}
                {isCurrent && detail.canMergeSeparate && <MenuItem disabled={dirty || saving} label={translate("ci3.menu.merge")} help={translate("ci3.menu.mergeHelp")}
                  onClick={() => { setActionsOpen(false); setMergeOpen(true); }} testId="button-merge-separate" />}
              </div>
            )}
          </div>
        </div>
      </header>

      {!isCurrent && currentTerm && (
        <div className="flex flex-wrap items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-sm" style={amberBox} role="status" data-testid="strip-readonly-season">
          <span>{translate("ci3.stripReadOnly", {
            label: term.seasonLabel,
            status: translate(`rfpContracts.status.${term.displayStatus}`, { defaultValue: term.displayStatus }).toLowerCase(),
            when: term.startDate > (detail.companyDay ?? coloradoToday()) ? translate("ci3.starts", { date: dateOnly(term.startDate) }) : translate("ci3.ended", { date: dateOnly(term.endedEarlyOn ?? term.endDate) }),
          })}</span>
          <Button size="sm" variant="outline" className="sm:ml-auto" disabled={saving} onClick={() => selectTerm(currentTerm.id)} data-testid="button-back-to-current">
            {translate("ci3.backToCurrent")}</Button>
        </div>
      )}

      {confirmMove && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm" role="alert" data-testid="bar-confirm-status">
          <span>Change this season to {confirmMove}?</span>
          <Button size="sm" disabled={moveBusy} onClick={() => changeStatus(confirmMove)} data-testid="button-confirm-status">Confirm</Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirmMove(null)} data-testid="button-cancel-status">Cancel</Button>
        </div>
      )}
      {errors.status && <p className="text-sm text-destructive" data-testid="error-status">{errors.status}</p>}

      {((source && isNotRenewing(source)) || endedEarly || coverage) && <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {source && isNotRenewing(source) && <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground" data-testid="text-not-renewing">
          <span>{translate("nonRenewal.strip", {
            reason: NON_RENEWAL_LABELS[i18n.language?.startsWith("es") ? "es" : "en"][source.nonRenewalReason as keyof typeof NON_RENEWAL_LABELS.en] ?? source.nonRenewalReason,
            date: dateOnly(source.nonRenewalOn!), name: source.nonRenewalByName ?? "—",
          })}</span>
          {detail.canUndoNonRenewal && !source.endedEarlyOn && <Button size="sm" variant="ghost" disabled={dirty || saving || undoBusy}
            onClick={() => void undoNonRenewal()} data-testid="button-undo-not-renewing">{translate("nonRenewal.undo")}</Button>}
        </div>}
        {endedEarly && <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground" data-testid="text-ended-early">
          <span>{translate("endEarly.strip", { date: dateOnly(term.endedEarlyOn!), reason: reasonLabel(term.endedEarlyReason) })}</span>
          {owner && term.canUndoEndEarly && <Button size="sm" variant="ghost" disabled={dirty || saving || undoEndBusy}
            onClick={() => void undoEndEarly()} data-testid="button-undo-end-early">{translate("endEarly.undo")}</Button>}
        </div>}
        {coverage && <span className="text-sm text-muted-foreground" data-testid="text-coverage-context">{coverage}</span>}
      </div>}

      {laterYear && set && (
        <p className="text-sm rounded-md border bg-muted/40 p-2" data-testid="note-status-follows">
          Year {set.year} of the {set.firstSeason}–{set.lastSeason} renewal. Status follows {set.firstSeason}.
        </p>
      )}
      {(seasonLine !== detail.line || seasonForm !== detail.form) && (
        <p className="text-sm text-muted-foreground flex flex-wrap items-center gap-2" data-testid="text-season-line-form">
          This season: <LineBadge line={seasonLine} /> {seasonForm === "ours" ? "Our form" : "Their form"}
        </p>
      )}

      <div className="grid grid-cols-2 gap-2 sm:gap-3 sm:[grid-template-columns:repeat(auto-fit,minmax(11rem,1fr))]" data-testid="tiles-at-a-glance">
        <span className="hidden" data-testid="text-season">{term.seasonLabel}</span>
        {tiles}
      </div>

      <BillingSection term={term} billingStartMonth={detail.billingStartMonth} projection={billingProjection} open={billingOpen} onToggle={setBillingOpenStored} focus={billingFocus}
        snow={snow} snowLineOnly={seasonLine === "snow"} canEdit={editable} editing={editingPanel === "billing"} editDisabled={saving}
        chargeDisabled={dirty || saving || !editable || !owner}
        onEditSchedule={() => { setBillingOpenStored(true); openPanel("billing"); }}
        onAddCharge={() => setCharge({ kind: "add" })} onEndCharge={component => setCharge({ kind: "end", component })} onChangeCharge={() => setCharge({ kind: "change" })}
        editor={editingPanel === "billing" && (
            <div className="space-y-3 overflow-x-auto" data-testid="form-billing">
              {snow && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-xs text-muted-foreground space-y-1">Snow pricing
                    <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" data-testid="select-snow-pricing"
                      value={f.snowPricing ?? term.snowPricing ?? "time_and_materials"} onChange={e => setF({ snowPricing: e.target.value })}>
                      <option value="time_and_materials">Time and materials</option><option value="flat_rate">Flat rate</option>
                    </select>
                  </label>
                  {(f.snowPricing ?? term.snowPricing) === "flat_rate" && (
                    <label className="text-xs text-muted-foreground space-y-1">Flat snow price ($)
                      <Input inputMode="decimal" data-testid="input-field-flat" value={f.flatInput ?? (term.snowFlatPriceCents != null ? centsToInput(term.snowFlatPriceCents) : "")}
                        onChange={e => setF({ flatInput: e.target.value })} />
                    </label>
                  )}
                </div>
              )}
              <ScheduleModeToggle mode={mode} storedMode={storedMode} onChange={m => {
                if (m === "explicit" && !explicit && payments) setExplicit(explicitFromLines(payments, term.startDate, term.endDate));
                setSchedMode(m);
              }} />
              {mode === "explicit" && explicitRowsDraft
                ? <ExplicitScheduleEditor draft={explicitRowsDraft} onChange={setExplicit} startDate={term.startDate} endDate={term.endDate}
                    feesOnly={seasonLine === "snow" && (f.snowPricing ?? term.snowPricing) !== "flat_rate"} />
                : <PaymentEditor lines={paymentRows} onChange={setPayments} startMonth={startMonthOf(term.startDate)} line={seasonLine}
                    snowPricing={f.snowPricing ?? term.snowPricing} flatSnowAllowed={(f.snowPricing ?? term.snowPricing) === "flat_rate"} errors />}
              {editBar("billing", paymentsDirty || fieldsDirty)}
            </div>
        )}
        notices={<>
          {editingPanel !== "billing" && editable && owner && storedMode === "pattern" && !!term.paymentPattern?.length && <RestorePatternPayments term={term} feesOnly={tmOnly}
            disabled={dirty || saving} save={async payload => {
              await api("PUT", `/api/contract-center/terms/${term.id}/payments`, payload);
              await refresh(); await invalidateContractQueries(qc);
              toast({ title: translate("restorePattern.done") });
            }} />}
          {preStartConflict && <p className="mt-2 flex items-start gap-1.5 rounded-md border p-2 text-sm" style={amberBox} role="status" data-testid="warning-prestart-conflict">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{translate("contractIntegrity.preStartConflict")}</p>}
          {outsideRows.length > 0 && <div className="mt-3 space-y-1" data-testid="list-outside-season">
            <p className="text-xs font-medium text-muted-foreground">{translate("contractIntegrity.outsideTitle")}</p>
            <ul className="divide-y rounded-md border text-sm">
              {outsideRows.map(b => <li key={`${b.component}-${b.month}`} className="flex flex-wrap items-center justify-between gap-2 px-2 py-1 text-muted-foreground" data-testid={`row-outside-${b.component}-${b.month}`}>
                <span className="line-through decoration-muted-foreground/50">{b.component} · {monthLabel(b.month, i18n.language)}</span>
                <span className="tabular-nums">{money(b.amountCents)}</span>
                <span className="w-full text-xs font-medium" style={{ color: "var(--ts-waiting)" }}>{translate("contractIntegrity.outside")}</span>
              </li>)}
            </ul>
          </div>}
        </>} />
      {charge && <ChargeDialog key={`${term.id}:${charge.kind}:${charge.component ?? ""}`} target={charge} term={term} projection={billingProjection}
        companyId={user!.activeCompanyId} userId={user!.id} post={(url, body) => api("POST", url, body)} onClose={() => setCharge(null)}
        onSaved={async first => {
          const kind = charge.kind; setCharge(null);
          await refresh(); await invalidateContractQueries(qc);
          setBillingOpenStored(true); setBillingFocus({ key: first, n: Date.now() });
          toast({ title: translate(kind === "add" ? "billingSection.added" : kind === "end" ? "billingSection.ended" : "billingSection.changed") });
        }} />}

      {!editable && <div className="text-sm text-muted-foreground rounded-md bg-muted/50 p-2 flex flex-wrap items-center gap-2" data-testid={["lost", "cancelled"].includes(term.status) ? "note-closed-season" : "note-past-season"}>
        <span>{translate(["lost", "cancelled"].includes(term.status) ? "contractDocuments.closedSeason" : "contractDocuments.pastSeason")}</span>
        {canCorrect && <Button size="sm" variant="outline" data-testid="button-correct-season" onClick={() => setCorrectionOpen(true)}>{translate("pastSeasonCorrection.button")}</Button>}
      </div>}
      {correcting && <div className="rounded-md border p-3 text-sm flex flex-wrap items-center gap-2" style={amberBox} data-testid="strip-correcting">
        <span>{translate("pastSeasonCorrection.strip", { label: term.seasonLabel, reason: correction.reason })}</span>
        <Button size="sm" variant="outline" disabled={saving} data-testid="button-correction-done" onClick={() => {
          if (dirty) setPending({ kind: "done" }); else { resetEdits(); setCorrection(null); }
        }}>{translate("pastSeasonCorrection.done")}</Button>
      </div>}
      {correctionOpen && <PastSeasonCorrectionDialog key={term.id} open onClose={() => setCorrectionOpen(false)} onStart={reason => {
        setCorrection({ termId: term.id, companyId: user!.activeCompanyId, reason }); setCorrectionOpen(false);
      }} />}
      {editingPanel && ["signed", "active", "renewed"].includes(term.status) && <p className="text-sm rounded-md border p-2" style={amberBox} data-testid="note-signed-edit">Changes to a signed contract are recorded in History.</p>}
      {term.needsReview && (
        <div className="rounded-md border p-3 space-y-2" style={amberBox} data-testid="banner-needs-review">
          <div className="flex items-center gap-2"><ReviewChip /><span className="text-sm font-medium">This season needs review</span>
            {ordinaryEditable && <Button size="sm" className="ml-auto" onClick={markReviewed} data-testid="button-mark-reviewed">Mark reviewed</Button>}</div>
          {reviewItems.length > 0 && <ul className="list-disc pl-5 text-sm">{reviewItems.map((r, i) => <li key={i}>{r}</li>)}</ul>}
          {errors.review && <p className="text-sm text-destructive">{errors.review}</p>}
        </div>
      )}

      {bar && (
        <div className="sticky top-2 z-20 flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm shadow-sm" style={amberBox} role="alert" data-testid="bar-discard">
          <span>{editingPanel ? `${PANEL_LABEL[editingPanel]} has unsaved changes.` : "Unsaved changes."} Save or discard them first?</span>
          {bar.kind !== "cancel" && <Button size="sm" disabled={saving} onClick={() => void saveThenProceed()} data-testid="button-save-and-continue">{saving ? "Saving..." : "Save"}</Button>}
          <Button size="sm" variant="destructive" disabled={saving} onClick={discard} data-testid="button-discard">Discard</Button>
          <Button size="sm" variant="outline" disabled={saving} onClick={keepEditing} data-testid="button-keep-editing">Keep editing</Button>
        </div>
      )}

      <NotRenewingDialog target={nonRenewalOpen ? { id: detail.id, customerName: detail.customer.name } : null}
        onClose={() => setNonRenewalOpen(false)} />
      <EndEarlyDialog target={endEarly} onClose={() => setEndEarly(null)} />
      <RestoreWorkedDialog target={restoreWorked} onClose={() => setRestoreWorked(null)} />
      <DeleteSeasonDialog target={deleteSeasonTarget} onClose={() => setDeleteSeasonTarget(null)}
        onDeleted={auditTermId => { resetEdits(); history.replaceState(null, "", `#term-${auditTermId}`); setSelectedId(auditTermId); }} />
      <MergeSeparateDialog target={mergeOpen ? detail : null} onClose={() => setMergeOpen(false)} />
      <RenewDialog target={renewOpen ? { id: detail.id, customerName: detail.customer.name } : null} onClose={() => setRenewOpen(false)}
        onCreated={termId => { resetEdits(); setSignPrompt(false); setConfirmMove(null); setMenuOpen(false); history.replaceState(null, "", `#term-${termId}`); setSelectedId(termId); }} />

      <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,380px),1fr))] items-start" data-testid="grid-panels">
        <Panel id="documents" title="Documents" tone={TONE.grey} meta={`${term.documents.length + (term.coveredBy?.length ?? 0)} file${term.documents.length + (term.coveredBy?.length ?? 0) === 1 ? "" : "s"}`}>
          <div className="space-y-3 min-w-0" data-testid="tab-documents-body">
            {coveredSigned && <p className="text-sm rounded-md border bg-muted/40 p-2" data-testid="note-covered-signed">
              {translate("contractDocuments.coveredSigned", { season: coveredSigned.fromSeasonLabel })}
            </p>}
            {(ordinaryEditable || signedSetOwner) && (
              <div className="flex flex-wrap gap-2">
                {(["signed", "their_form", "other"] as const).map(kind => (
                  <ContractUploadButton key={kind} label={kind === "signed" ? "Signed copy" : kind === "their_form" ? "Their form" : "Other"} testId={`upload-${kind}`}
                    uploadUrlPath={`/api/contract-center/terms/${term.id}/documents/upload-url`} registerPath={`/api/contract-center/terms/${term.id}/documents`}
                    extraBody={{ kind }} options={TERM_UPLOAD_OPTIONS} accept=".pdf,.doc,.docx,.png,.jpg,.jpeg"
                    companyId={user?.activeCompanyId} onError={setUploadError}
                    onUploaded={async result => { setUploadError(null); activation.offer(result as ActivationResponse, detail.customer.name); if (kind === "signed" && term.status === "sent") setSignPrompt(true); void refresh().catch(() => setUploadError(translate("customerActivation.refreshFailed"))); }} />
                ))}
              </div>
            )}
            {activation.dialog}
            {uploadError && <p className="text-sm text-destructive" role="alert" data-testid="error-upload">{uploadError}</p>}
            {signPrompt && term.status === "sent" && (
              <div className="flex items-center gap-2 rounded-md border p-3 text-sm" data-testid="prompt-mark-signed">
                <span>Mark this contract signed?</span>
                <Button size="sm" disabled={moveBusy} onClick={() => changeStatus("signed")} data-testid="button-prompt-signed-yes">Yes</Button>
                <Button size="sm" variant="ghost" onClick={() => setSignPrompt(false)} data-testid="button-prompt-signed-no">No</Button>
              </div>
            )}
            <SeasonDocuments key={term.id} term={term} terms={detail.terms} selectTerm={selectTerm} refresh={refresh}
              canRemove={owner || !!user?.isSuperAdminBool} companyId={user?.activeCompanyId}
              onRemoved={async () => { await refresh(); await invalidateContractQueries(qc); }} />
          </div>
        </Panel>

        <Panel id="details" title="Contract details" tone={TONE.grey} {...editProps("details")}>
          {editingPanel === "details" ? (
            <div className="space-y-3" data-testid="form-term-fields">
              <div className="grid gap-3 sm:grid-cols-2">
                {FIELD_INPUTS.map(i => (
                  <label key={i.key} className="text-xs text-muted-foreground space-y-1">{i.label}
                    <Input type={i.key.endsWith("Date") ? "date" : "text"} value={String(fieldValue(i.key))} data-testid={`input-field-${i.key}`}
                      onChange={e => setF({ [i.key]: e.target.value } as FieldDraft)} />
                  </label>
                ))}
                {snow && (
                  <label className="text-xs text-muted-foreground space-y-1 sm:col-span-2">{translate("cp1.snowTriggers")}
                    <Input value={String(fieldValue("snowTriggers"))} data-testid="input-field-snowTriggers" onChange={e => setF({ snowTriggers: e.target.value })} />
                  </label>
                )}
              </div>
              {snow && <SnowTriggerDepthInputs value={{
                snowWalksInches: fieldValue("snowWalksInches"), snowDrivesInches: fieldValue("snowDrivesInches"),
              }} onChange={(key, raw) => setF({ [key]: raw })} />}
              {editBar("details", fieldsDirty)}
            </div>
          ) : (
            <DetailsList items={[
              { key: "seasonLabel", label: "Season", value: term.seasonLabel },
              { key: "startDate", label: "Start date", value: term.startDate ? dateOnly(term.startDate) : null },
              { key: "endDate", label: "End date", value: term.endDate ? dateOnly(term.endDate) : null },
              { key: "legalName", label: "Legal name", value: term.legalName || detail.customer.name },
              { key: "managingAgentName", label: "Managing agent", value: term.managingAgentName },
              { key: "projectContact", label: "Project contact", value: term.projectContact },
              { key: "contactPhone", label: "Phone", value: term.contactPhone },
              { key: "contactEmail", label: "Email", value: term.contactEmail },
              { key: "projectAddress", label: "Address", value: term.projectAddress },
              { key: "po", label: "PO", value: term.po },
              ...(snow ? [{ key: "snowTriggers", label: translate("cp1.snowTriggers"), value: term.snowTriggers?.trim() || translate("cp1.notStated"),
                after: <SnowTriggerDepthDisplay {...term} /> }] : []),
              { key: "notes", label: "Notes", value: term.notes, clamp: true },
            ]} />
          )}
          {snow && !term.snowTriggers?.trim() && <p className="text-sm text-amber-700" role="status">{translate("cp1.notStated")}</p>}
        </Panel>

        <Panel id="scope" title="Scope" tone={lineTone(seasonLine)} meta={`${scopeCount} service${scopeCount === 1 ? "" : "s"}`} {...editProps("scope")}>
          {seasonLine !== "snow" && <ScopeCalendarState loading={!calendar.entries && !calendar.isError} error={calendar.isError}
            empty={calendar.entries?.length === 0} retry={() => void calendar.refetch()} />}
          {editingPanel === "scope" ? (
            <div className="space-y-3 overflow-x-auto">
              {/* Snow triggers belong to Contract details; the scope panel shows them read-only. */}
              <fieldset disabled={seasonLine !== "snow" && !calendar.entries}>
              <ScopeEditor calendar={calendar.entries ?? []} line={seasonLine} rows={scopeRows} editing onChange={setScope} snowTriggers={term.snowTriggers ?? null} onSnowTriggers={() => undefined} hideSnowTriggers />
              </fieldset>
              {editBar("scope", scopeDirty)}
            </div>
          ) : <ScopeSummary key={term.id} rows={scopeBase} calendar={calendar.entries ?? []} tone={lineTone(seasonLine)} />}
        </Panel>

        <Panel id="rates" title="Rates" tone={TONE.grey} meta={translate("contractRates.count", { count: term.rates.length })} {...editProps("rates")}>
          {editingPanel === "rates" ? (
            <div className="space-y-3 overflow-x-auto">
              <RatesEditor line={seasonLine} rows={rateRows} editing onChange={setRates} />
              {editBar("rates", ratesDirty)}
            </div>
          ) : (
            <>
              <RatesSummary rates={term.rates} />
              <ContractStandardRates key={term.id} line={seasonLine} rates={term.rates} />
            </>
          )}
        </Panel>

        <Panel id="history" title="History" tone={TONE.grey} meta={`${term.history.length} entr${term.history.length === 1 ? "y" : "ies"}`}>
          <HistoryList key={term.id} term={term} />
        </Panel>
      </div>
    </div>
  );
}

export default function ContractPage({ initialHash }: { initialHash?: string } = {}) {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const companyId = user?.activeCompanyId;
  const detailQ = useQuery<ContractDetail>({ queryKey: [LIST_KEY, id, companyId, user?.id], retry: false, staleTime: 30_000, refetchOnWindowFocus: true,
    queryFn: async () => (await apiRequest("GET", `${LIST_KEY}/${id}`, undefined, { headers: { "X-Company-Id": companyId ?? "" } })).json() });
  const notFound = detailQ.isError && errorStatus(detailQ.error) === 404;
  const legacyQ = useQuery<{ agreementId: string }>({ queryKey: [`${LIST_KEY}/by-legacy`, id], enabled: notFound, retry: false });

  useRecordRecent("contract", detailQ.data?.id);
  if (detailQ.isLoading || (notFound && legacyQ.isLoading)) return <div className="space-y-3" data-testid="loading-contract"><Skeleton className="h-8 w-72" /><Skeleton className="h-24 w-full" /><Skeleton className="h-64 w-full" /></div>;
  if (detailQ.data) return <ContractView key={`${companyId}:${detailQ.data.id}`} detail={detailQ.data} initialHash={initialHash ?? (typeof window !== "undefined" ? window.location.hash : "")} />;
  if (notFound && legacyQ.data?.agreementId) return <Redirect to={`/dashboard/contracts/${legacyQ.data.agreementId}`} replace />;
  const uncopied = notFound && legacyQ.isError && errorStatus(legacyQ.error) === 404;
  if (uncopied) {
    return (
      <div className="rounded-md border p-10 text-center space-y-3" data-testid="state-uncopied">
        <p className="font-medium">This contract hasn't been copied to the Contract Center yet</p>
        <Button variant="outline" asChild><Link href="/dashboard/contracts/old" data-testid="link-old-page">Open the old contracts page</Link></Button>
      </div>
    );
  }
  return (
    <div className="rounded-md border p-10 text-center space-y-3" data-testid="error-contract">
      <AlertTriangle className="w-6 h-6 mx-auto text-destructive" />
      <p className="text-sm">{errorText(legacyQ.error ?? detailQ.error)}</p>
      <Button variant="outline" onClick={() => { detailQ.refetch(); if (notFound) legacyQ.refetch(); }} data-testid="button-retry-contract">Try again</Button>
    </div>
  );
}
