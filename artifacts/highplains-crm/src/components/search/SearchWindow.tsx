import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Building2, ClipboardList, FileText, FolderKanban, Receipt, X, type LucideIcon } from "lucide-react";
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { useIsMobile } from "@/hooks/use-mobile";
import { apiRequest } from "@/lib/queryClient";
import { canViewBilling } from "@/lib/billing";
import { useInvoiceCenterFeature } from "@/lib/invoices";
import { getRecentItems } from "@/lib/last-viewed-customer";
import { cn } from "@/lib/utils";
import type { NavUser } from "@/components/nav/navConfig";
import {
  RECENT_MAX, SEARCH_MAX, SEARCH_MIN, SEARCH_TYPES, mayFind, searchAccessFor,
  type SearchGroup, type SearchItem, type SearchType,
} from "../../../../../lib/db/src/globalSearch";
import CustomerPreviewPanel from "./CustomerPreviewPanel";
import { matchPages, useSearchPages, type SearchPage } from "./searchPages";
import { Marked, statusLabel, subtitleText } from "./searchText";

type Filter = "all" | SearchType | "page";
type Entry = { value: string; record?: SearchItem; page?: SearchPage };
interface Section { key: string; heading: string; entries: Entry[]; seeAll?: SearchType }

const ICONS: Record<SearchType, LucideIcon> = { customer: Building2, ticket: ClipboardList, contract: FileText, estimate: FolderKanban, invoice: Receipt };
const record = (item: SearchItem): Entry => ({ value: `${item.type}:${item.id}`, record: item });
const page = (item: SearchPage): Entry => ({ value: `page:${item.href}`, page: item });
/** Enter on a button inside the window presses that button, not the highlighted result. */
const keepEnter = (e: KeyboardEvent) => { if (e.key === "Enter") e.stopPropagation(); };

function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

export default function SearchWindow({ go, close }: { go: (href: string) => void; close: () => void }) {
  const { t } = useTranslation();
  const user = useAuth().user!;
  const isMobile = useIsMobile();
  const companyId = user.activeCompanyId;
  const scope = [companyId, user.id, user.activeRole];
  const headers = { headers: { "X-Company-Id": companyId } };
  const billing = canViewBilling(user);
  const invoiceCenter = useInvoiceCenterFeature(companyId, user.id, billing);
  const access = searchAccessFor(user.activeRole, billing, invoiceCenter.enabled);
  const types = SEARCH_TYPES.filter(type => mayFind(access, type));
  const { pages, tools } = useSearchPages(user as NavUser);

  const [input, setInput] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [highlighted, setHighlighted] = useState("");
  const [phoneCustomer, setPhoneCustomer] = useState<SearchItem | null>(null);
  const q = input.trim();
  const typing = q.length >= SEARCH_MIN;
  const settled = useSettled(q, 200);
  const current = settled === q;
  const serverType = filter === "all" || filter === "page" ? null : filter;

  const search = useQuery<{ groups: SearchGroup[] }>({
    queryKey: ["/api/search", ...scope, settled, serverType],
    enabled: filter !== "page" && settled.length >= SEARCH_MIN && current,
    queryFn: async ({ signal }) => (await apiRequest("GET",
      `/api/search?${new URLSearchParams({ q: settled, ...(serverType ? { type: serverType } : {}) })}`, undefined,
      { ...headers, signal })).json(),
    retry: false, staleTime: 0, gcTime: 0,
  });
  const [refs] = useState(() => getRecentItems(companyId).slice(0, RECENT_MAX).map(r => `${r.type}:${r.id}`).join(","));
  const recent = useQuery<{ items: SearchItem[] }>({
    queryKey: ["/api/search/recent", ...scope, refs],
    enabled: !!refs,
    queryFn: async ({ signal }) => (await apiRequest("GET", `/api/search/recent?${new URLSearchParams({ items: refs })}`,
      undefined, { ...headers, signal })).json(),
    retry: false, staleTime: 0, gcTime: 0,
  });

  // Only results for exactly what is typed now are ever shown.
  const server = typing && filter !== "page";
  const source = server ? search : recent;
  const loading = server ? !current || (search.isFetching && !search.data) : !typing && filter !== "page" && !!refs && recent.isFetching && !recent.data;
  const failed = !loading && filter !== "page" && (!typing || current) && source.isError;

  const sections = useMemo(() => {
    const out: Section[] = [];
    if (typing) {
      if (filter !== "page" && current) for (const group of search.data?.groups ?? []) {
        out.push({ key: group.type, heading: t(`headerBar.search.${group.type}s`), entries: group.items.map(record),
          ...(group.hasMore && filter === "all" ? { seeAll: group.type } : {}) });
      }
      if (filter === "all" || filter === "page") {
        const found = matchPages(pages, q).map(page);
        if (found.length) out.push({ key: "pages", heading: t("headerBar.search.pages"), entries: found });
      }
    } else if (filter === "page") {
      out.push({ key: "pages", heading: t("headerBar.search.pages"), entries: pages.map(page) });
    } else {
      const opened = (recent.data?.items ?? []).filter(item => filter === "all" || item.type === filter).slice(0, 5).map(record);
      if (opened.length) out.push({ key: "recent", heading: t("headerBar.search.recent"), entries: opened });
      if (filter === "all") out.push({ key: "tools", heading: t("headerBar.search.tools"), entries: tools.map(page) });
    }
    return out.filter(section => section.entries.length);
  }, [typing, filter, current, search.data, recent.data, pages, tools, q, t]);

  const active = sections.flatMap(s => s.entries).find(e => e.value === highlighted);
  // The preview follows the highlight once it rests.
  const restingValue = useSettled(active?.value ?? "", 150);
  const resting = active && active.value === restingValue ? active : undefined;

  const open = (entry: Entry) => {
    if (entry.page) return go(entry.page.href);
    if (isMobile && entry.record!.type === "customer") return setPhoneCustomer(entry.record!);
    go(entry.record!.href);
  };
  const filters: Filter[] = ["all", ...types, "page"];
  const filterLabel = (key: Filter) => t(`headerBar.search.${key === "all" ? "all" : `${key}s`}`);
  const noMatches = typing && !loading && !failed && !sections.length;

  return (
    <Command shouldFilter={false} value={highlighted} onValueChange={setHighlighted} label={t("headerBar.search.title")}
      className="min-h-0 flex-1 rounded-none">
      <div className="flex items-center border-b [&_[cmdk-input-wrapper]]:border-0">
        <div className="min-w-0 flex-1">
          <CommandInput autoFocus value={input} onValueChange={setInput} maxLength={SEARCH_MAX}
            placeholder={t("headerBar.search.placeholder")} data-testid="input-header-search" className="h-12" />
        </div>
        <Button variant="ghost" size="icon" className="mr-2 shrink-0" onClick={close} onKeyDown={keepEnter}
          aria-label={t("headerBar.search.close")} data-testid="button-search-close"><X aria-hidden="true" className="h-4 w-4" /></Button>
      </div>
      <div className="flex shrink-0 gap-1 overflow-x-auto border-b px-3 py-2" role="group" aria-label={t("headerBar.search.typeFilter")} onKeyDown={keepEnter}>
        {filters.map(key => (
          <Button key={key} size="sm" variant={filter === key ? "default" : "ghost"} aria-pressed={filter === key}
            className="h-7 shrink-0 px-2.5 text-xs" onClick={() => setFilter(key)} data-testid={`filter-search-${key}`}>
            {filterLabel(key)}
          </Button>
        ))}
      </div>
      <div className="relative flex min-h-0 flex-1">
        <CommandList className="max-h-none min-w-0 flex-1" data-testid="search-results">
          {loading && <p className="p-4 text-center text-sm text-muted-foreground" role="status" data-testid="search-loading">{t("headerBar.search.loading")}</p>}
          {failed && <div className="space-y-2 p-4 text-center" role="alert" data-testid="search-failed" onKeyDown={keepEnter}>
            <p className="text-sm text-destructive">{t("headerBar.search.failed")}</p>
            <Button size="sm" variant="outline" onClick={() => void source.refetch()} data-testid="button-search-retry">{t("headerBar.search.tryAgain")}</Button>
          </div>}
          {noMatches && <p className="p-8 text-center text-sm text-muted-foreground" data-testid="search-empty">{t("headerBar.search.noMatches")}</p>}
          {!typing && filter !== "all" && filter !== "page" && !loading && !failed && !sections.length &&
            <p className="p-8 text-center text-sm text-muted-foreground">{t("headerBar.search.typeToSearch")}</p>}
          {sections.map(section => (
            <CommandGroup key={section.key} heading={section.heading} data-testid={`search-group-${section.key}`}>
              {section.entries.map(entry => {
                const Icon = entry.page ? entry.page.icon : ICONS[entry.record!.type];
                const title = entry.page ? entry.page.label : entry.record!.title;
                const subtitle = entry.record ? subtitleText(entry.record, t) : null;
                const status = entry.record && entry.record.type !== "customer" ? statusLabel(entry.record, t) : null;
                return (
                  <CommandItem key={entry.value} value={entry.value} onSelect={() => open(entry)} data-testid={`search-item-${entry.value}`}
                    className="min-h-10 cursor-pointer data-[selected='true']:bg-rail-active data-[selected=true]:text-rail-active-foreground">
                    <Icon aria-hidden="true" className="shrink-0 opacity-70" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium"><Marked text={title} q={typing ? q : ""} /></span>
                      {subtitle && <span className="block truncate text-xs opacity-75"><Marked text={subtitle} q={typing ? q : ""} /></span>}
                    </span>
                    {status && <span className="max-w-[9rem] shrink-0 truncate text-xs opacity-75">{status}</span>}
                  </CommandItem>
                );
              })}
              {section.seeAll && <CommandItem value={`all:${section.seeAll}`} onSelect={() => setFilter(section.seeAll!)}
                data-testid={`search-see-all-${section.seeAll}`}
                className="cursor-pointer text-xs text-muted-foreground data-[selected='true']:bg-rail-active data-[selected=true]:text-rail-active-foreground">
                {t("headerBar.search.seeAll")}
              </CommandItem>}
            </CommandGroup>
          ))}
        </CommandList>
        {!isMobile && <aside className="w-[330px] shrink-0 overflow-y-auto border-l" data-testid="search-preview">
          {resting?.record?.type === "customer"
            ? <CustomerPreviewPanel key={resting.record.id} item={resting.record} go={go} />
            : resting?.record ? <div className="space-y-3 p-4" data-testid="preview-record">
              <div>
                <p className="text-xs font-medium text-muted-foreground">{t(`headerBar.search.one.${resting.record.type}`)}</p>
                <h3 className="text-base font-semibold break-words">{resting.record.title}</h3>
              </div>
              <p className="text-sm">{resting.record.type === "contract" ? subtitleText(resting.record, t) : resting.record.subtitle}</p>
              {statusLabel(resting.record, t) && <p className="text-sm text-muted-foreground">{statusLabel(resting.record, t)}</p>}
              <div onKeyDown={keepEnter}><Button size="sm" onClick={() => go(resting.record!.href)} data-testid="button-preview-open">{t("headerBar.search.open")}</Button></div>
            </div> : <p className="p-6 text-center text-sm text-muted-foreground">{t("headerBar.search.previewHint")}</p>}
        </aside>}
        {/* The results stay mounted underneath, so Back returns to the same place. */}
        {isMobile && phoneCustomer && <div className="absolute inset-0 overflow-y-auto bg-popover" data-testid="search-phone-preview" onKeyDown={keepEnter}>
          <Button variant="ghost" size="sm" className="m-2 gap-1" onClick={() => setPhoneCustomer(null)} data-testid="button-preview-back">
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />{t("headerBar.search.back")}
          </Button>
          <CustomerPreviewPanel item={phoneCustomer} go={go} />
        </div>}
      </div>
      {!isMobile && <div className="flex shrink-0 gap-4 border-t px-3 py-2 text-xs text-muted-foreground">
        <span><kbd className="font-mono">↑↓</kbd> {t("headerBar.search.move")}</span>
        <span><kbd className="font-mono">Enter</kbd> {t("headerBar.search.open")}</span>
        <span><kbd className="font-mono">Esc</kbd> {t("headerBar.search.close")}</span>
      </div>}
    </Command>
  );
}
