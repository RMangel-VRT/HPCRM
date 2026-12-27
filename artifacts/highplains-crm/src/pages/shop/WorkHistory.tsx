import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { Link } from "wouter";
import { DatePickerField } from "@/components/DatePickerField";
import { LoadFailed, PageHeader } from "@/components/equipment/shopBits";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SHOP_PATHS, useShopQuery, useShopText, type ShopJob } from "@/lib/shop";
import type { EquipmentWithTicketCount } from "@shared/schema";

const PAGE_SIZE = 25;
const EMPTY = { q: "", equipmentId: "all", kind: "all", from: "", to: "" };

export default function WorkHistory() {
  const { t, day, money, jobTitle } = useShopText();
  const [filter, setFilter] = useState(EMPTY);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const change = (next: Partial<typeof EMPTY>) => { setFilter(current => ({ ...current, ...next })); setPage(1); };
  useEffect(() => {
    const timer = setTimeout(() => { if (search !== filter.q) change({ q: search }); }, 300);
    return () => clearTimeout(timer);
  }, [search, filter.q]);

  const { data: equipment } = useQuery<EquipmentWithTicketCount[]>({ queryKey: ["/api/equipment"] });
  const query = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
  for (const [key, value] of Object.entries(filter)) if (value && value !== "all") query.set(key, value);
  const { data, isError } = useShopQuery<{ jobs: ShopJob[]; total: number }>(`/history?${query}`);
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE));
  const date = (key: "from" | "to") => (
    <DatePickerField value={filter[key] ? new Date(`${filter[key]}T00:00:00`) : undefined} placeholder={t(`shop.history.${key}`)}
      onChange={value => change({ [key]: value ? format(value, "yyyy-MM-dd") : "" })} data-testid={`input-history-${key}`} />
  );

  return (
    <div className="space-y-4" data-testid="shop-history">
      <PageHeader title={t("shop.rail.history")} subtitle={t("shop.history.subtitle")} />
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        <Input value={search} onChange={e => setSearch(e.target.value)} placeholder={t("shop.history.search")}
          aria-label={t("shop.history.search")} data-testid="input-history-search" />
        <Select value={filter.equipmentId} onValueChange={equipmentId => change({ equipmentId })}>
          <SelectTrigger aria-label={t("shop.unitLabel")} data-testid="select-history-unit"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("shop.history.allUnits")}</SelectItem>
            {equipment?.map(e => <SelectItem key={e.id} value={e.id}>{e.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={filter.kind} onValueChange={kind => change({ kind })}>
          <SelectTrigger aria-label={t("shop.history.kind")} data-testid="select-history-kind"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("shop.history.allKinds")}</SelectItem>
            <SelectItem value="service">{t("shop.kinds.service")}</SelectItem>
            <SelectItem value="repair">{t("shop.kinds.repair")}</SelectItem>
          </SelectContent>
        </Select>
        {date("from")}
        {date("to")}
      </div>
      {isError ? <LoadFailed /> : !data ? <Skeleton className="h-64 w-full" /> : !data.jobs.length ? (
        <p className="text-muted-foreground">{t("shop.history.none")}</p>
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("shop.history.work")}</TableHead>
                <TableHead>{t("shop.unitLabel")}</TableHead>
                <TableHead>{t("shop.finished")}</TableHead>
                <TableHead>{t("shop.history.doneBy")}</TableHead>
                <TableHead className="text-right">{t("shop.history.cost")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.jobs.map(job => (
                <TableRow key={job.id} data-testid={`row-history-${job.id}`}>
                  <TableCell className="min-w-[180px] font-medium">
                    <Link href={SHOP_PATHS.job(job.id)} className="hover:underline">{jobTitle(job.title)}</Link>
                  </TableCell>
                  <TableCell>{job.unit.name}<span className="block text-xs text-muted-foreground">{job.unit.description}</span></TableCell>
                  <TableCell className="whitespace-nowrap">{day(job.finishedOn!)}</TableCell>
                  <TableCell>{job.vendorName || t("shop.ourShop")}</TableCell>
                  <TableCell className="text-right">{money(job.totalCents)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 text-sm">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t("shop.history.previous")}</Button>
          <span>{page} / {pages}</span>
          <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>{t("shop.history.next")}</Button>
        </div>
      )}
    </div>
  );
}
