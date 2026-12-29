import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { History, Loader2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { formatCentsUsd } from "@/lib/snowRun";
import { apiErrorText, shortDateYear, snowJson, SNOW_QUERY_OPTIONS } from "@/lib/snow";
import {
  SNOW_HISTORY_MATCH_STATUSES, winterOf,
  type SnowHistoryInvoiceDto, type SnowHistoryInvoicePage, type SnowHistoryMatchStatus, type SnowHistoryStormDto, type SnowHistorySummaryDto,
} from "../../../../lib/db/src/snowGuideContracts";

const API = "/api/snow/history";
const ALL = "__all__", NONE = "__none__";
const PAGE_SIZE = 50;
const winterLabel = (w: number) => `${w}–${String((w + 1) % 100).padStart(2, "0")}`;
const dayNumber = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;

/** Storms near the invoice first choice; if none are near, its whole winter. */
function stormChoices(storms: SnowHistoryStormDto[], invoiceDate: string) {
  const near = storms.filter(s => dayNumber(s.startDate) >= dayNumber(invoiceDate) - 45 && dayNumber(s.startDate) <= dayNumber(invoiceDate) + 14);
  return near.length ? near : storms.filter(s => winterOf(s.startDate) === winterOf(invoiceDate));
}

interface Patch { id: string; status: "confirmed" | "excluded" | "needs_review"; stormId?: string }

export default function SnowHistory() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const companyId = user?.activeCompanyId ?? null;

  const [range, setRange] = useState<{ from: number; to: number } | null>(null);
  const [filters, setFilters] = useState({ customerId: ALL, winter: ALL, status: ALL });
  const [reviewPage, setReviewPage] = useState(1);
  const [allPage, setAllPage] = useState(1);
  useEffect(() => { setRange(null); setFilters({ customerId: ALL, winter: ALL, status: ALL }); setReviewPage(1); setAllPage(1); }, [companyId]);

  const summaryQ = useQuery<SnowHistorySummaryDto>({
    queryKey: [API, companyId],
    queryFn: () => snowJson("GET", API, companyId),
    enabled: !!companyId,
    ...SNOW_QUERY_OPTIONS,
    refetchInterval: q => (q.state.data?.latestImport?.status === "running" ? 2000 : false),
  });
  const reviewParams = `page=${reviewPage}&pageSize=${PAGE_SIZE}&status=needs_review`;
  const allParams = new URLSearchParams({ page: String(allPage), pageSize: String(PAGE_SIZE) });
  for (const [k, v] of Object.entries(filters)) if (v !== ALL) allParams.set(k, v);
  const invoicesQuery = (params: string) => ({
    queryKey: [`${API}/invoices`, companyId, params],
    queryFn: () => snowJson<SnowHistoryInvoicePage>("GET", `${API}/invoices?${params}`, companyId),
    enabled: !!companyId,
    ...SNOW_QUERY_OPTIONS,
  });
  const reviewQ = useQuery<SnowHistoryInvoicePage>(invoicesQuery(reviewParams));
  const allQ = useQuery<SnowHistoryInvoicePage>(invoicesQuery(allParams.toString()));

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: [API] });
    void qc.invalidateQueries({ queryKey: [`${API}/invoices`] });
  };
  // Reload the invoice lists once a background load finishes.
  const status = summaryQ.data?.latestImport?.status;
  const previousStatus = useRef(status);
  useEffect(() => {
    if (previousStatus.current === "running" && status !== "running") void qc.invalidateQueries({ queryKey: [`${API}/invoices`] });
    previousStatus.current = status;
  }, [status, qc]);
  // Settling the last row of a page must not leave the list on an empty page.
  useEffect(() => { if (reviewQ.data && !reviewQ.data.items.length && reviewPage > 1) setReviewPage(reviewPage - 1); }, [reviewQ.data, reviewPage]);
  useEffect(() => { if (allQ.data && !allQ.data.items.length && allPage > 1) setAllPage(allPage - 1); }, [allQ.data, allPage]);

  const onError = (e: Error) => { toast({ title: t("snow.history.saveFailed"), description: apiErrorText(e), variant: "destructive" }); refresh(); };
  const load = useMutation({
    mutationFn: (body: { fromWinter: number; toWinter: number }) => snowJson("POST", `${API}/import`, companyId, body),
    onSuccess: refresh, onError,
  });
  const patch = useMutation({
    mutationFn: ({ id, ...body }: Patch) => snowJson("PATCH", `${API}/invoices/${encodeURIComponent(id)}`, companyId, body),
    onSuccess: refresh, onError,
  });
  const confirmAll = useMutation({
    mutationFn: () => snowJson<{ confirmed: number }>("POST", `${API}/confirm-suggested`, companyId, {}),
    onSuccess: r => { toast({ title: t("snow.history.confirmedCount", { count: r.confirmed }) }); refresh(); }, onError,
  });
  const link = useMutation({
    mutationFn: (v: { qboCustomerId: string; customerId: string | null }) =>
      snowJson("PUT", `${API}/customer-links/${encodeURIComponent(v.qboCustomerId)}`, companyId, { customerId: v.customerId }),
    onSuccess: refresh, onError,
  });

  const data = summaryQ.data;
  const running = status === "running" || load.isPending;
  const from = range?.from ?? data?.defaults.fromWinter ?? 0;
  const to = range?.to ?? data?.defaults.toWinter ?? 0;
  const winterOptions = data ? Array.from({ length: data.currentWinter - data.minWinter + 1 }, (_, i) => data.currentWinter - i) : [];

  const stormText = (s: SnowHistoryStormDto) => t("snow.history.storm", {
    dates: s.startDate === s.endDate ? shortDateYear(s.startDate) : `${shortDateYear(s.startDate)} – ${shortDateYear(s.endDate)}`,
    inches: s.snowfallIn, low: s.lowIn, high: s.highIn,
  });
  const services = (row: SnowHistoryInvoiceDto) => {
    const totals = new Map<string, { label: string; quantity: number; unit: string }>();
    for (const line of row.services) {
      const label = line.kind === "work" ? t(`snow.history.measures.${line.measure}`) : line.kind === "check" ? t("snow.history.checkService") : line.itemName;
      const entry = totals.get(label) ?? { label, quantity: 0, unit: line.kind === "work" ? (line.measure === "ice_melt_lbs" ? "lb" : "h") : "×" };
      entry.quantity += line.quantity ?? 0;
      totals.set(label, entry);
    }
    return [...totals.values()].map(e => (e.quantity ? `${e.label} ${Math.round(e.quantity * 100) / 100} ${e.unit}` : e.label)).join(", ");
  };
  const property = (row: SnowHistoryInvoiceDto) => (
    <div>
      <div className="font-medium">{row.customerName ?? row.qboCustomerName}</div>
      {!row.customerName && <Badge variant="outline">{t("snow.history.notLinked")}</Badge>}
    </div>
  );
  const pager = (page: SnowHistoryInvoicePage | undefined, set: (n: number) => void, id: string) =>
    page && page.total > page.pageSize ? (
      <div className="flex items-center justify-end gap-2 pt-3 text-sm">
        <span className="text-muted-foreground">{t("snow.history.pageOf", { page: page.page, pages: Math.ceil(page.total / page.pageSize) })}</span>
        <Button variant="outline" size="sm" disabled={page.page <= 1} onClick={() => set(page.page - 1)} data-testid={`button-${id}-prev`}>{t("snow.history.previous")}</Button>
        <Button variant="outline" size="sm" disabled={page.page * page.pageSize >= page.total} onClick={() => set(page.page + 1)} data-testid={`button-${id}-next`}>{t("snow.history.next")}</Button>
      </div>
    ) : null;
  const invoiceHead = (
    <>
      <TableHead>{t("snow.history.col.property")}</TableHead>
      <TableHead>{t("snow.history.col.invoice")}</TableHead>
      <TableHead>{t("snow.history.col.date")}</TableHead>
      <TableHead>{t("snow.history.col.services")}</TableHead>
      <TableHead className="text-right">{t("snow.history.col.amount")}</TableHead>
    </>
  );
  const invoiceCells = (row: SnowHistoryInvoiceDto) => (
    <>
      <TableCell>{property(row)}</TableCell>
      <TableCell>{row.docNumber || "—"}</TableCell>
      <TableCell className="whitespace-nowrap">{shortDateYear(row.invoiceDate)}</TableCell>
      <TableCell className="max-w-[280px]">{services(row)}</TableCell>
      <TableCell className="text-right whitespace-nowrap">{formatCentsUsd(row.amountCents)}</TableCell>
    </>
  );
  const listState = (q: typeof reviewQ, empty: string) =>
    q.isLoading ? <Skeleton className="h-24 w-full" />
      : q.isError ? <p className="text-sm text-destructive">{t("snow.history.loadFailed")}</p>
        : !q.data?.items.length ? <p className="text-sm text-muted-foreground">{empty}</p> : null;

  const latest = data?.latestImport;
  const counts = data?.lastDone?.counts;

  return (
    <div className="space-y-6" data-testid="snow-history-page">
      <div>
        <div className="flex items-center gap-2">
          <History className="h-6 w-6 text-primary" />
          <h1 className="text-2xl font-bold tracking-tight" data-testid="text-page-title">{t("snow.history.title")}</h1>
        </div>
        <p className="text-sm text-muted-foreground mt-2">{t("snow.history.intro")}</p>
      </div>

      {summaryQ.isError && (
        <div className="flex items-center gap-2 text-sm">
          <span className="text-destructive">{t("snow.history.loadFailed")}</span>
          <Button variant="outline" size="sm" onClick={() => summaryQ.refetch()}>{t("snow.shell.retry")}</Button>
        </div>
      )}
      {summaryQ.isLoading && <Skeleton className="h-32 w-full" />}

      {data && (
        <>
          <Card>
            <CardHeader><CardTitle className="text-base">{t("snow.history.loadTitle")}</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {data.canImport ? (
                <div className="flex items-end gap-3 flex-wrap">
                  {(["from", "to"] as const).map(end => (
                    <div key={end} className="space-y-1">
                      <Label>{t(`snow.history.${end}Winter`)}</Label>
                      <Select value={String(end === "from" ? from : to)} disabled={running}
                        onValueChange={v => setRange({ from, to, [end]: Number(v) })}>
                        <SelectTrigger className="w-[140px]" data-testid={`select-winter-${end}`}><SelectValue /></SelectTrigger>
                        <SelectContent>{winterOptions.map(w => <SelectItem key={w} value={String(w)}>{winterLabel(w)}</SelectItem>)}</SelectContent>
                      </Select>
                    </div>
                  ))}
                  <Button disabled={running || from > to} onClick={() => load.mutate({ fromWinter: from, toWinter: to })} data-testid="button-load-history">
                    {running && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}{t("snow.history.load")}
                  </Button>
                </div>
              ) : <p className="text-sm text-muted-foreground">{t("snow.history.adminOnly")}</p>}
              <p className="text-sm" data-testid="text-last-load">
                {data.lastLoadedAt
                  ? t("snow.history.lastLoaded", { when: new Date(data.lastLoadedAt).toLocaleString(i18n.language) })
                  : t("snow.history.neverLoaded")}
              </p>
              {status === "running" && latest && (
                <p className="flex items-center gap-2 text-sm" role="status" data-testid="status-history-running">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {t("snow.history.running", { from: winterLabel(latest.fromWinter), to: winterLabel(latest.toWinter) })}
                </p>
              )}
              {latest?.status === "failed" && (
                <p className="text-sm text-destructive" role="alert" data-testid="status-history-failed">
                  {t(`snow.history.failed.${latest.failedPart ?? "save"}`)}{latest.error ? ` (${latest.error})` : ""} {t("snow.history.nothingSaved")}
                </p>
              )}
              {counts && <p className="text-sm text-muted-foreground" data-testid="text-last-counts">{t("snow.history.counts", { ...counts })}</p>}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">{t("snow.history.byWinter")}</CardTitle></CardHeader>
            <CardContent>
              {!data.winters.length ? <p className="text-sm text-muted-foreground">{t("snow.history.empty")}</p> : (
                <>
                  <Table>
                    <TableHeader><TableRow>
                      <TableHead>{t("snow.history.col.winter")}</TableHead>
                      <TableHead className="text-right">{t("snow.history.col.invoices")}</TableHead>
                      <TableHead className="text-right">{t("snow.history.col.properties")}</TableHead>
                      <TableHead className="text-right">{t("snow.history.col.billed")}</TableHead>
                    </TableRow></TableHeader>
                    <TableBody>{data.winters.map(w => (
                      <TableRow key={w.winter} data-testid={`row-winter-${w.winter}`}>
                        <TableCell>{winterLabel(w.winter)}</TableCell>
                        <TableCell className="text-right">{w.invoices}</TableCell>
                        <TableCell className="text-right">{w.properties}</TableCell>
                        <TableCell className="text-right">{formatCentsUsd(w.totalCents)}</TableCell>
                      </TableRow>
                    ))}</TableBody>
                  </Table>
                  <p className="text-xs text-muted-foreground mt-2">{t("snow.history.byWinterNote")}</p>
                </>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-3 flex-wrap space-y-0">
              <CardTitle className="text-base">{t("snow.history.needsLook", { count: data.needsReview })}</CardTitle>
              <Button variant="outline" size="sm" disabled={!data.suggested || confirmAll.isPending} onClick={() => confirmAll.mutate()} data-testid="button-confirm-all">
                {t("snow.history.confirmAll", { count: data.suggested })}
              </Button>
            </CardHeader>
            <CardContent>
              {listState(reviewQ, t("snow.history.nothingToReview")) ?? (
                <Table>
                  <TableHeader><TableRow>{invoiceHead}<TableHead>{t("snow.history.col.suggested")}</TableHead><TableHead /></TableRow></TableHeader>
                  <TableBody>{reviewQ.data!.items.map(row => (
                    <TableRow key={row.id} data-testid={`row-review-${row.id}`}>
                      {invoiceCells(row)}
                      <TableCell>{row.storm ? stormText(row.storm) : <span className="text-muted-foreground">{t("snow.history.noStorm")}</span>}</TableCell>
                      <TableCell>
                        <div className="flex items-center justify-end gap-2 flex-wrap">
                          <Button size="sm" disabled={!row.storm || patch.isPending} onClick={() => patch.mutate({ id: row.id, status: "confirmed" })} data-testid={`button-confirm-${row.id}`}>{t("snow.history.confirm")}</Button>
                          <Select value="" disabled={patch.isPending} onValueChange={stormId => patch.mutate({ id: row.id, status: "confirmed", stormId })}>
                            <SelectTrigger className="h-9 w-[190px]" data-testid={`select-storm-${row.id}`}><SelectValue placeholder={t("snow.history.chooseStorm")} /></SelectTrigger>
                            <SelectContent>
                              {stormChoices(data.storms, row.invoiceDate).filter(s => s.id !== row.storm?.id)
                                .map(s => <SelectItem key={s.id} value={s.id}>{stormText(s)}</SelectItem>)}
                            </SelectContent>
                          </Select>
                          <Button size="sm" variant="ghost" disabled={patch.isPending} onClick={() => patch.mutate({ id: row.id, status: "excluded" })} data-testid={`button-exclude-${row.id}`}>{t("snow.history.leaveOut")}</Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}</TableBody>
                </Table>
              )}
              {pager(reviewQ.data, setReviewPage, "review")}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">{t("snow.history.unlinkedTitle")}</CardTitle></CardHeader>
            <CardContent>
              {!data.unlinked.length ? <p className="text-sm text-muted-foreground">{t("snow.history.allLinked")}</p> : (
                <>
                  <p className="text-sm text-muted-foreground mb-3">{t("snow.history.unlinkedIntro")}</p>
                  <Table>
                    <TableHeader><TableRow>
                      <TableHead>{t("snow.history.col.qboCustomer")}</TableHead>
                      <TableHead className="text-right">{t("snow.history.col.invoices")}</TableHead>
                      <TableHead className="text-right">{t("snow.history.col.billed")}</TableHead>
                      <TableHead>{t("snow.history.col.property")}</TableHead>
                    </TableRow></TableHeader>
                    <TableBody>{data.unlinked.map(c => (
                      <TableRow key={c.qboCustomerId} data-testid={`row-unlinked-${c.qboCustomerId}`}>
                        <TableCell>{c.name}</TableCell>
                        <TableCell className="text-right">{c.invoices}</TableCell>
                        <TableCell className="text-right">{formatCentsUsd(c.totalCents)}</TableCell>
                        <TableCell>
                          <Select value={c.customerId ?? NONE} disabled={link.isPending}
                            onValueChange={v => link.mutate({ qboCustomerId: c.qboCustomerId, customerId: v === NONE ? null : v })}>
                            <SelectTrigger className="w-[260px]" data-testid={`select-link-${c.qboCustomerId}`}><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value={NONE}>{t("snow.history.leaveUnlinked")}</SelectItem>
                              {data.properties.map(p => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                            </SelectContent>
                          </Select>
                        </TableCell>
                      </TableRow>
                    ))}</TableBody>
                  </Table>
                </>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">{t("snow.history.allTitle")}</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div className="flex gap-3 flex-wrap">
                {([
                  ["customerId", t("snow.history.allProperties"), data.properties.map(p => [p.id, p.name])],
                  ["winter", t("snow.history.allWinters"), data.winters.map(w => [String(w.winter), winterLabel(w.winter)])],
                  ["status", t("snow.history.allStatuses"), SNOW_HISTORY_MATCH_STATUSES.map(s => [s, t(`snow.history.status.${s}`)])],
                ] as [keyof typeof filters, string, string[][]][]).map(([key, everything, options]) => (
                  <Select key={key} value={filters[key]} onValueChange={v => { setFilters(f => ({ ...f, [key]: v })); setAllPage(1); }}>
                    <SelectTrigger className="w-[220px]" aria-label={everything} data-testid={`select-filter-${key}`}><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ALL}>{everything}</SelectItem>
                      {options.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                ))}
              </div>
              {listState(allQ, t("snow.history.noMatches")) ?? (
                <Table>
                  <TableHeader><TableRow>{invoiceHead}<TableHead>{t("snow.history.col.storm")}</TableHead><TableHead>{t("snow.history.col.status")}</TableHead><TableHead /></TableRow></TableHeader>
                  <TableBody>{allQ.data!.items.map(row => (
                    <TableRow key={row.id} data-testid={`row-history-${row.id}`}>
                      {invoiceCells(row)}
                      <TableCell>{row.storm ? stormText(row.storm) : "—"}</TableCell>
                      <TableCell><Badge variant="secondary">{t(`snow.history.status.${row.matchStatus as SnowHistoryMatchStatus}`)}</Badge></TableCell>
                      <TableCell className="text-right">
                        {(row.matchStatus === "confirmed" || row.matchStatus === "excluded") && (
                          <Button size="sm" variant="outline" disabled={patch.isPending} onClick={() => patch.mutate({ id: row.id, status: "needs_review" })} data-testid={`button-reopen-${row.id}`}>{t("snow.history.reopen")}</Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}</TableBody>
                </Table>
              )}
              {pager(allQ.data, setAllPage, "all")}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">{t("snow.history.otherTitle", { count: data.otherLines.length })}</CardTitle></CardHeader>
            <CardContent>
              {!data.otherLines.length ? <p className="text-sm text-muted-foreground">{t("snow.history.noOther")}</p> : (
                <div className="max-h-96 overflow-auto">
                  <Table>
                    <TableHeader><TableRow>
                      <TableHead>{t("snow.history.col.qboCustomer")}</TableHead>
                      <TableHead>{t("snow.history.col.invoice")}</TableHead>
                      <TableHead>{t("snow.history.col.date")}</TableHead>
                      <TableHead>{t("snow.history.col.item")}</TableHead>
                      <TableHead className="text-right">{t("snow.history.col.amount")}</TableHead>
                    </TableRow></TableHeader>
                    <TableBody>{data.otherLines.map(line => (
                      <TableRow key={line.id}>
                        <TableCell>{line.qboCustomerName}</TableCell>
                        <TableCell>{line.docNumber || "—"}</TableCell>
                        <TableCell className="whitespace-nowrap">{shortDateYear(line.invoiceDate)}</TableCell>
                        <TableCell>
                          <div>{line.itemName}</div>
                          {line.description && <div className="text-xs text-muted-foreground">{line.description}</div>}
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap">{formatCentsUsd(line.amountCents)}</TableCell>
                      </TableRow>
                    ))}</TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
