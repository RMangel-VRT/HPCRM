import { useMemo } from "react";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { useTranslation } from "react-i18next";
import { ArrowRight, ExternalLink, FileText } from "lucide-react";
import { RFP_ONBOARDING_KEYS, rfpOnboardingDone, type RfpActionTicket } from "@shared/schema";
import { useAuth } from "@/hooks/use-auth";
import { isCalendarDate } from "@/lib/estimateBuilder";
import { coloradoDayOf, formatDollars, formatRfpDate, responseDueIn, rfpAnswerKey } from "@/lib/rfpActionList";
import { rfpLadderModel } from "@/lib/rfpLadder";
import { RfpStepLadder } from "@/components/rfps/RfpStepLadder";
import { StatusPill } from "@/components/contracts/ContractBadges";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** The subset of GET /api/tickets/:id/details this panel reads (same payload TicketDetail caches). */
export interface RfpDetailsPayload {
  ticket: { id: string; documents?: string[] | null; documentNames?: string[] | null };
  statuses: { id: string; statusKey?: string | null; fields?: { id: string; fieldKey: string }[] }[];
  fieldValues: { fieldId: string; value: string | null }[];
  statusHistory: { id: string; fromStatusId: string | null; toStatusId: string; notes: string | null; createdAt: string }[];
}

/** Exactly TicketDetail's key and fetch, so opening the ticket afterwards is instant. */
export function ticketDetailsKey(id: string, companyId: string | null | undefined, userId: string | undefined) {
  return ["/api/tickets", id, "details", companyId, userId] as const;
}

const docUrl = (doc: string) => doc.startsWith("/objects/") ? doc : `/objects/${doc.replace(/^\/[^/]+\/[^/]+\//, "")}`;

function Field({ label, children, testId }: { label: string; children: ReactNode; testId: string }) {
  return (
    <div className="grid grid-cols-[112px_minmax(0,1fr)] gap-2 py-1 text-xs">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words" data-testid={testId}>{children}</dd>
    </div>
  );
}

export function RfpRowDetails({ row, today, ticketHref, onBeforeNavigate }: {
  row: RfpActionTicket; today: string; ticketHref: string; onBeforeNavigate: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const lang = i18n.language;
  const companyId = user?.activeCompanyId;
  const details = useQuery<RfpDetailsPayload>({
    queryKey: ticketDetailsKey(row.id, companyId, user?.id),
    queryFn: async ({ signal }) => {
      const res = await fetch(`/api/tickets/${encodeURIComponent(row.id)}/details`, {
        signal, credentials: "include", headers: companyId ? { "X-Company-Id": companyId } : undefined,
      });
      if (!res.ok) throw new Error("Failed to load ticket");
      return res.json();
    },
    staleTime: 0,
  });
  const d = details.data;

  const view = useMemo(() => {
    if (!d) return null;
    const keyOfField = new Map<string, string>();
    for (const s of d.statuses ?? []) for (const f of s.fields ?? []) keyOfField.set(f.id, f.fieldKey);
    const answers: Record<string, string> = {};
    for (const v of d.fieldValues ?? []) { const k = keyOfField.get(v.fieldId); if (k && v.value != null) answers[k] = v.value; }
    const keyOfStatus = new Map((d.statuses ?? []).map(s => [s.id, s.statusKey ?? null]));
    const activity = [...(d.statusHistory ?? [])].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()).slice(0, 4);
    const model = rfpLadderModel({
      statuses: d.statuses ?? [], currentKey: row.statusKey, history: d.statusHistory ?? [], daysInStep: row.daysInStage,
      onboardingDone: rfpOnboardingDone(row.answers ?? {}), onboardingTotal: RFP_ONBOARDING_KEYS.length,
    });
    return { answers, keyOfStatus, activity, model };
  }, [d, row.statusKey, row.daysInStage, row.answers]);

  const fmtDate = (v: string | null | undefined) => !v ? null : isCalendarDate(v.slice(0, 10)) ? formatRfpDate(v.slice(0, 10), lang, today) : v;
  const dueIn = responseDueIn(row, today);
  const dueRaw = row.answers?.proposal_due_date ?? view?.answers.proposal_due_date ?? null;
  const answer = (kind: "service" | "source", value: string | null | undefined) => value
    ? t(rfpAnswerKey(kind, value), { defaultValue: value }) : null;
  const dash = <span className="text-muted-foreground">{t("rfpActions.details.none")}</span>;

  return (
    <div className="rfp-panel mx-3 mb-3 border bg-card p-4" data-testid={`panel-${row.id}`}>
      {details.isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive" data-testid={`panel-error-${row.id}`}>
          <span>{t("rfpActions.details.error")}</span>
          <Button size="sm" variant="outline" onClick={() => void details.refetch()} data-testid={`button-panel-retry-${row.id}`}>{t("rfpActions.retry")}</Button>
        </div>
      ) : !view ? (
        <div role="status" aria-label={t("rfpActions.details.loading")} className="space-y-2" data-testid={`panel-loading-${row.id}`}>
          <Skeleton className="h-10 w-full" /><Skeleton className="h-24 w-full" />
        </div>
      ) : (
        <div className="space-y-4">
          <RfpStepLadder model={view.model} testId={`ladder-${row.id}`} />
          <div className="grid gap-4 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)]">
            <section aria-labelledby={`req-${row.id}`} data-testid={`section-request-${row.id}`}>
              <h3 id={`req-${row.id}`} className="mb-1 text-[11px] font-bold uppercase tracking-[0.1em] text-muted-foreground">{t("rfpActions.details.request")}</h3>
              <dl>
                <Field label={t("rfpActions.details.service")} testId={`detail-service-${row.id}`}>{answer("service", view.answers.service_request_type ?? row.answers?.service_request_type) ?? dash}</Field>
                <Field label={t("rfpActions.details.source")} testId={`detail-source-${row.id}`}>{answer("source", view.answers.request_source) ?? dash}</Field>
                <Field label={t("rfpActions.details.responseDue")} testId={`detail-due-${row.id}`}>
                  {dueRaw ? <span className={cn(dueIn !== null && dueIn <= 7 && "font-semibold text-[hsl(var(--est-danger))]")}>
                    {fmtDate(dueRaw)}{dueIn !== null && <> · {dueIn === 0 ? t("rfpActions.details.today") : dueIn > 0 ? t("rfpActions.details.inDays", { count: dueIn }) : t("rfpActions.details.daysAgo", { count: -dueIn })}</>}
                  </span> : dash}
                </Field>
                <Field label={t("rfpActions.details.desiredStart")} testId={`detail-start-${row.id}`}>{fmtDate(view.answers.desired_start_date) ?? dash}</Field>
                <Field label={t("rfpActions.details.scope")} testId={`detail-scope-${row.id}`}>{view.answers.service_scope ? <span className="whitespace-pre-wrap">{view.answers.service_scope}</span> : dash}</Field>
                <Field label={t("rfpActions.details.documents")} testId={`detail-docs-${row.id}`}>
                  {d?.ticket.documents?.length ? <ul className="space-y-0.5">{d.ticket.documents.map((doc, i) => (
                    <li key={i}><a href={docUrl(doc)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid={`link-doc-${row.id}-${i}`}>
                      <FileText className="h-3 w-3" aria-hidden />{d.ticket.documentNames?.[i] || t("rfpActions.details.documentN", { n: i + 1 })}<ExternalLink className="h-3 w-3" aria-hidden /></a></li>
                  ))}</ul> : dash}
                </Field>
              </dl>
            </section>
            <section aria-labelledby={`con-${row.id}`} data-testid={`section-contract-${row.id}`}>
              <h3 id={`con-${row.id}`} className="mb-1 text-[11px] font-bold uppercase tracking-[0.1em] text-muted-foreground">{t("rfpActions.details.contract")}</h3>
              {row.contracts.length ? <ul className="space-y-1.5">{row.contracts.map(c => (
                <li key={c.termId} className="rounded border bg-background/60 p-2 text-xs" data-testid={`detail-contract-${c.termId}`}>
                  <Link href={`/dashboard/contracts/${encodeURIComponent(c.agreementId)}`} className="font-medium underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    {t(`rfpContracts.line.${c.line}`)} · {c.seasonLabel}
                  </Link>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-muted-foreground">
                    <StatusPill status={c.displayStatus} />
                    <span>{t(`rfpContracts.form.${c.form}`)}</span>
                    <span className="font-semibold tabular-nums text-foreground">{c.line === "snow" && c.snowPricing === "time_and_materials" ? t("rfpContracts.tm") : c.annualPriceCents == null ? t("rfpActions.details.none") : t("rfpActions.details.perYear", { amount: formatDollars(c.annualPriceCents, lang) })}</span>
                  </div>
                </li>
              ))}</ul> : <p className="text-xs text-muted-foreground" data-testid={`detail-no-contract-${row.id}`}>{t("rfpActions.details.noContract")}</p>}
            </section>
            <section aria-labelledby={`act-${row.id}`} data-testid={`section-activity-${row.id}`}>
              <h3 id={`act-${row.id}`} className="mb-1 text-[11px] font-bold uppercase tracking-[0.1em] text-muted-foreground">{t("rfpActions.details.activity")}</h3>
              {view.activity.length ? <ol className="space-y-1.5">{view.activity.map(h => {
                const to = view.keyOfStatus.get(h.toStatusId);
                const ymd = coloradoDayOf(h.createdAt);
                return (
                  <li key={h.id} className="grid grid-cols-[auto_minmax(0,1fr)] gap-3 text-xs" data-testid={`activity-${h.id}`}>
                    <span className="whitespace-nowrap tabular-nums text-muted-foreground">{ymd ? formatRfpDate(ymd, lang, today) : ""}</span>
                    <span>{to ? t("rfpActions.details.movedTo", { step: t(`rfpLadder.step.${to}`) }) : t("rfpActions.details.statusChanged")}
                      {h.notes ? <span className="block truncate text-muted-foreground">{h.notes}</span> : null}</span>
                  </li>
                );
              })}</ol> : <p className="text-xs text-muted-foreground">{t("rfpActions.details.noActivity")}</p>}
            </section>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-xs text-muted-foreground">
            <span data-testid={`panel-footer-${row.id}`}>
              {row.assignee?.name ?? t("rfpActions.unassigned")} · {t("rfpActions.details.forDays", { step: t(`rfpLadder.step.${row.statusKey}`), count: row.daysInStage })}
            </span>
            <Button size="sm" asChild>
              <Link href={ticketHref} onClick={onBeforeNavigate} data-testid={`panel-open-ticket-${row.id}`}>{t("rfpActions.actions.openTicket")}<ArrowRight className="ml-1.5 h-3.5 w-3.5" /></Link>
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
