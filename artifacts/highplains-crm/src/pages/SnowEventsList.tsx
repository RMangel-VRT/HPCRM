import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useState, useMemo } from "react";
import { Link } from "wouter";
import { SnowSeasonPicker } from "@/components/snow/SnowSeasonPicker";
import { useSnowSeasonParam, withSeason } from "@/lib/snow";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Snowflake,
  Plus,
  Search,
  Calendar,
  BarChart3,
  CloudSnow,
  ArrowUpDown,
  ExternalLink,
  AlertTriangle,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { snowJson } from "@/lib/snow";
import { LIVE_QUERY, runningKey, stormListKey, type RunningResponse } from "@/lib/snowRun";
import { inchesText } from "@/components/snow/runSheetBits";
import type { SnowEventWithDetails } from "@shared/schema";
import { SNOW_RANGES } from "@shared/schema";

type SortField = "date" | "range" | "properties" | "tickets" | "status";
type SortDirection = "asc" | "desc";

function getStatusVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "draft": return "secondary";
    case "ready": return "default";
    case "locked": return "outline";
    default: return "secondary";
  }
}

export default function SnowEventsList() {
  const { t } = useTranslation();
  const seasonParam = useSnowSeasonParam();
  const [searchQuery, setSearchQuery] = useState("");
  const [rangeFilter, setRangeFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [sortField, setSortField] = useState<SortField>("date");
  const [sortDirection, setSortDirection] = useState<SortDirection>("desc");


  const { user } = useAuth();
  const companyId = user?.activeCompanyId ?? null;
  const { data: events, isLoading } = useQuery<SnowEventWithDetails[]>({
    queryKey: stormListKey(companyId),
    queryFn: () => snowJson<SnowEventWithDetails[]>("GET", "/api/snow-events", companyId),
    enabled: !!companyId,
    ...LIVE_QUERY,
  });
  const running = useQuery<RunningResponse>({
    queryKey: runningKey(companyId),
    queryFn: () => snowJson<RunningResponse>("GET", "/api/snow/running", companyId),
    enabled: !!companyId,
    ...LIVE_QUERY,
  });
  const liveEvent = running.data?.event ?? null;
  const liveSheets = running.data?.sheets ?? null;
  const liveRange = liveEvent ? events?.find(e => e.id === liveEvent.id)?.snowRange : undefined;
  const rd = running.data?.readiness ?? null;
  const unassignedNeeds = rd ? rd.totalNeeds - rd.assignedNeeds : 0;

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDirection(d => d === "asc" ? "desc" : "asc");
    } else {
      setSortField(field);
      setSortDirection("desc");
    }
  };

  const filtered = useMemo(() => {
    if (!events) return [];
    let result = [...events];

    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      result = result.filter(e =>
        (e.eventName || "").toLowerCase().includes(q) ||
        e.snowRange.toLowerCase().includes(q)
      );
    }
    if (rangeFilter !== "all") {
      result = result.filter(e => e.snowRange === rangeFilter);
    }
    if (statusFilter !== "all") {
      result = result.filter(e => e.status === statusFilter);
    }

    result.sort((a, b) => {
      const dir = sortDirection === "asc" ? 1 : -1;
      switch (sortField) {
        case "date":
          return (new Date(a.eventStartDateTime).getTime() - new Date(b.eventStartDateTime).getTime()) * dir;
        case "range":
          return a.snowRange.localeCompare(b.snowRange) * dir;
        case "properties":
          return (a.propertyCount - b.propertyCount) * dir;
        case "tickets":
          return (a.ticketCount - b.ticketCount) * dir;
        case "status":
          return a.status.localeCompare(b.status) * dir;
        default:
          return 0;
      }
    });

    return result;
  }, [events, searchQuery, rangeFilter, statusFilter, sortField, sortDirection]);

  const stats = useMemo(() => {
    if (!events) return { total: 0, draft: 0, ready: 0, locked: 0 };
    return {
      total: events.length,
      draft: events.filter(e => e.status === "draft").length,
      ready: events.filter(e => e.status === "ready").length,
      locked: events.filter(e => e.status === "locked").length,
    };
  }, [events]);

  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-48" />
        <div className="grid gap-4 md:grid-cols-4">
          {[1, 2, 3, 4].map(i => <Skeleton key={i} className="h-24" />)}
        </div>
        <Skeleton className="h-64" />
      </div>
    );
  }

  return (
    <div className="space-y-6" data-testid="snow-events-page">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-2">
          <Snowflake className="h-6 w-6 text-primary" />
          <h1 className="text-2xl font-bold tracking-tight" data-testid="text-page-title">{t("snow.stormEvents")}</h1>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <SnowSeasonPicker />
          <Link href={withSeason("/dashboard/snow/new", seasonParam)}>
            <Button data-testid="button-new-storm">
              <Plus className="w-4 h-4 mr-2" />
              {t("snow.newStormEvent")}
            </Button>
          </Link>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">{t("snow.totalEvents")}</CardTitle>
            <CloudSnow className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold" data-testid="text-total-events">{stats.total}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">{t("statuses.draft")}</CardTitle>
            <Calendar className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold" data-testid="text-draft-count">{stats.draft}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">{t("statuses.ready")}</CardTitle>
            <BarChart3 className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold" data-testid="text-ready-count">{stats.ready}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">{t("statuses.locked")}</CardTitle>
            <Snowflake className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold" data-testid="text-locked-count">{stats.locked}</div>
          </CardContent>
        </Card>
      </div>

      {liveEvent && liveSheets && (
        <Card data-testid="card-running">
          <CardHeader className="flex flex-row items-center gap-3 flex-wrap space-y-0">
            <Badge variant="destructive">{t("snow.run.running")}</Badge>
            <div className="flex-1 min-w-0">
              <div className="font-semibold">{liveEvent.eventName || t("snow.untitledStorm")}</div>
              <div className="text-sm text-muted-foreground tabular-nums" data-testid="text-running-progress">
                {liveRange ? `${liveRange} \u00b7 ` : ""}
                {liveEvent.triggerInches != null ? `${t("snow.run.reportedInches", { inches: inchesText(liveEvent.triggerInches) })} \u00b7 ` : ""}
                {t("snow.run.orderLine", { timing: t(`snow.run.timings.${liveEvent.timing}`) })} &middot; {t("snow.run.stopsDone", { done: liveSheets.progress.done, total: liveSheets.progress.total })}
              </div>
            </div>
            <Link href={withSeason(`/dashboard/snow/${liveEvent.id}`, seasonParam)}>
              <Button data-testid="button-open-storm">{t("snow.run.openStorm")}</Button>
            </Link>
          </CardHeader>
        </Card>
      )}

      {rd && unassignedNeeds > 0 && (
        <Card className="px-4 py-3 flex items-center gap-2.5 flex-wrap" data-testid="card-plan-not-ready">
          <AlertTriangle className="h-4 w-4 text-[hsl(var(--est-warn))]" />
          <span className="text-sm flex-1">{t("snow.run.planNotReady", { team: unassignedNeeds, trig: rd.triggers, map: rd.map })}</span>
          <Link href={withSeason("/dashboard/snow/plan", seasonParam)}>
            <Button variant="outline" size="sm" data-testid="button-open-plan">{t("snow.run.openPlan")}</Button>
          </Link>
        </Card>
      )}

      <Card>
        <CardHeader>
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <CardTitle>{t("snow.stormEvents")}</CardTitle>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder={t("snow.searchPlaceholder")}
                  className="pl-8 w-full sm:w-[200px]"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  data-testid="input-search-events"
                />
              </div>
              <Select value={rangeFilter} onValueChange={setRangeFilter}>
                <SelectTrigger className="w-full sm:w-[140px]" data-testid="select-range-filter">
                  <SelectValue placeholder={t("snow.allRanges")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("snow.allRanges")}</SelectItem>
                  {SNOW_RANGES.map(r => (
                    <SelectItem key={r} value={r}>{r}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger className="w-full sm:w-[130px]" data-testid="select-status-filter">
                  <SelectValue placeholder={t("snow.allStatus")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("snow.allStatus")}</SelectItem>
                  <SelectItem value="draft">{t("statuses.draft")}</SelectItem>
                  <SelectItem value="ready">{t("statuses.ready")}</SelectItem>
                  <SelectItem value="locked">{t("statuses.locked")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {filtered.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground">
              <Snowflake className="h-12 w-12 mx-auto mb-3 opacity-50" />
              <p>{t("snow.noEventsFound")}</p>
              {events?.length === 0 && (
                <p className="text-sm mt-1">{t("snow.createFirst")}</p>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>
                      <Button variant="ghost" size="sm" className="gap-1 -ml-3" onClick={() => handleSort("date")} data-testid="button-sort-date">
                        {t("common.date")} <ArrowUpDown className="h-3 w-3" />
                      </Button>
                    </TableHead>
                    <TableHead>{t("common.name")}</TableHead>
                    <TableHead>
                      <Button variant="ghost" size="sm" className="gap-1 -ml-3" onClick={() => handleSort("range")} data-testid="button-sort-range">
                        {t("snow.range")} <ArrowUpDown className="h-3 w-3" />
                      </Button>
                    </TableHead>
                    <TableHead>
                      <Button variant="ghost" size="sm" className="gap-1 -ml-3" onClick={() => handleSort("properties")} data-testid="button-sort-properties">
                        {t("common.properties")} <ArrowUpDown className="h-3 w-3" />
                      </Button>
                    </TableHead>
                    <TableHead>
                      <Button variant="ghost" size="sm" className="gap-1 -ml-3" onClick={() => handleSort("tickets")} data-testid="button-sort-tickets">
                        {t("tickets.title")} <ArrowUpDown className="h-3 w-3" />
                      </Button>
                    </TableHead>
                    <TableHead>
                      <Button variant="ghost" size="sm" className="gap-1 -ml-3" onClick={() => handleSort("status")} data-testid="button-sort-status">
                        {t("common.status")} <ArrowUpDown className="h-3 w-3" />
                      </Button>
                    </TableHead>
                    <TableHead></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map(event => (
                    <TableRow key={event.id} data-testid={`row-event-${event.id}`}>
                      <TableCell className="font-medium whitespace-nowrap">
                        {new Date(event.eventStartDateTime).toLocaleDateString()}
                      </TableCell>
                      <TableCell className="max-w-[200px] truncate">
                        {event.eventName || "—"}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline">{event.snowRange}</Badge>
                      </TableCell>
                      <TableCell>{event.propertyCount}</TableCell>
                      <TableCell>{event.ticketCount}</TableCell>
                      <TableCell>
                        <Badge variant={getStatusVariant(event.status)}>
                          {event.billed ? t("snow.billed") : event.status}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <Link href={withSeason(`/dashboard/snow/${event.id}`, seasonParam)}>
                          <Button variant="ghost" size="icon" data-testid={`button-view-event-${event.id}`}>
                            <ExternalLink className="h-4 w-4" />
                          </Button>
                        </Link>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
