import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { formatDistanceToNow } from "date-fns";
import { enUS, es } from "date-fns/locale";
import { Link } from "wouter";
import { Bell, AlertCircle, Clock, ClipboardCheck, User, ChevronRight, X } from "lucide-react";
import {
  generalFilter, markNotificationRead, mentionsFilter, notificationCountOptions, notificationListOptions, useMentionsCount, useNotificationRead, useNotificationScope,
  type Notification,
} from "@/lib/notifications";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useToast } from "@/hooks/use-toast";
import { MentionRow, type MentionNotice } from "./MentionRow";

/** "Needs you" types. Mentions arrive through their own filtered list. */
const NEEDS_YOU_TYPES = ["overdue", "due_today", "assigned"];
const needsYou = (type: string) => type === "mentioned" || NEEDS_YOU_TYPES.includes(type);
const KNOWN_TYPES = ["assigned", "completed", "due_tomorrow", "due_today", "overdue", "mentioned"];
const typeKey = (type: string) => KNOWN_TYPES.includes(type) ? type : "other";

function TypeIcon({ type }: { type: string }) {
  switch (type) {
    case "assigned": return <User aria-hidden="true" className="h-4 w-4 text-blue-500" />;
    case "completed": return <ClipboardCheck aria-hidden="true" className="h-4 w-4 text-green-500" />;
    case "due_tomorrow": return <Clock aria-hidden="true" className="h-4 w-4 text-amber-500" />;
    case "due_today": return <AlertCircle aria-hidden="true" className="h-4 w-4 text-orange-500" />;
    case "overdue": return <AlertCircle aria-hidden="true" className="h-4 w-4 text-red-500" />;
    default: return <Bell aria-hidden="true" className="h-4 w-4 text-muted-foreground" />;
  }
}

function barColor(type: string) {
  switch (type) {
    case "assigned": return "bg-blue-500 dark:bg-blue-400";
    case "completed": return "bg-green-500 dark:bg-green-400";
    case "due_tomorrow": return "bg-amber-500 dark:bg-amber-400";
    case "due_today": return "bg-orange-500 dark:bg-orange-400";
    case "overdue": return "bg-red-500 dark:bg-red-400";
    default: return "bg-muted-foreground/40";
  }
}

function ClearButton({ id, label }: { id: string; label: string }) {
  const read = useNotificationRead();
  return (
    <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" aria-label={label} title={label}
      disabled={read.isPending} onClick={() => read.mutate(id)} data-testid={`button-clear-${id}`}>
      <X aria-hidden="true" className="h-3.5 w-3.5" />
    </Button>
  );
}

function NotificationItem({ notification }: { notification: Notification }) {
  const { t, i18n } = useTranslation();
  const read = useNotificationRead();
  return (
    <div className="flex items-start gap-1 pr-2 bg-muted/40" data-testid={`notification-item-${notification.id}`}>
      <Link href={`/dashboard/tickets/${notification.ticketId}`}
        onClick={() => read.mutate(notification.id)}
        className="flex flex-1 min-w-0 items-start gap-2 p-3 hover-elevate">
        <span className={`w-1 self-stretch rounded-full shrink-0 ${barColor(notification.type)}`} />
        <span className="mt-0.5 shrink-0"><TypeIcon type={notification.type} /></span>
        <span className="flex-1 min-w-0">
          <span className="block text-xs font-semibold text-muted-foreground" data-testid={`text-notification-type-${notification.id}`}>
            {t(`headerBar.bell.type.${typeKey(notification.type)}`)}
          </span>
          <span className="block text-sm font-medium">{notification.message}</span>
          <time dateTime={new Date(notification.createdAt).toISOString()} className="block text-xs text-muted-foreground mt-1">
            {formatDistanceToNow(new Date(notification.createdAt), { addSuffix: true, locale: i18n.language.startsWith("es") ? es : enUS })}
          </time>
        </span>
      </Link>
      <span className="pt-2"><ClearButton id={notification.id} label={t("headerBar.bell.clear")} /></span>
    </div>
  );
}

type Tab = "needs" | "updates";
const NO_ROWS: Notification[] = [];
const byNewest = (a: Notification, b: Notification) => +new Date(b.createdAt) - +new Date(a.createdAt);

/** The header bell: mentions and other notifications in "Needs you" and "Updates" tabs. */
export default function NotificationsDropdown() {
  const { t } = useTranslation();
  const scope = useNotificationScope();
  const { toast } = useToast();
  const [tab, setTab] = useState<Tab>("needs");
  const [notice, setNotice] = useState<MentionNotice>(null);
  const previousIds = useRef<Set<string>>(new Set());
  const isInitialLoad = useRef(true);

  const general = useQuery(notificationListOptions(generalFilter, scope, 10_000));
  const mentions = useQuery(notificationListOptions(mentionsFilter, scope));
  const mentionsCount = useMentionsCount();
  const generalCount = useQuery(notificationCountOptions(generalFilter, scope));
  const generalRows = general.data ?? NO_ROWS;
  const client = useQueryClient();
  const [clearingAll, setClearingAll] = useState(false);
  const clearAllUpdates = async (ids: string[]) => {
    setClearingAll(true);
    try { await Promise.allSettled(ids.map(id => markNotificationRead(client, id, scope))); } finally { setClearingAll(false); }
  };

  // New-notification toasts behave as before: general notifications only, not on first load.
  useEffect(() => {
    if (general.isLoading) return;
    const currentIds = new Set(generalRows.map(n => n.id));
    if (isInitialLoad.current) {
      previousIds.current = currentIds;
      isInitialLoad.current = false;
      return;
    }
    const fresh = generalRows.filter(n => !previousIds.current.has(n.id) && !n.isRead);
    if (fresh.length > 0) {
      for (const n of fresh) {
        toast({
          title: t(`headerBar.bell.toast.${typeKey(n.type)}`),
          description: n.message,
          duration: 8000,
          ...(needsYou(n.type) ? { variant: "destructive" as const } : {}),
        });
      }
      try { if ("vibrate" in navigator) navigator.vibrate(200); } catch { /* unsupported */ }
    }
    previousIds.current = currentIds;
  }, [generalRows, general.isLoading, toast, t]);

  const unreadMentions = (mentions.data ?? []).filter(n => !n.isRead).sort(byNewest);
  const unreadGeneral = generalRows.filter(n => !n.isRead).sort(byNewest);
  const needsRows = unreadGeneral.filter(n => needsYou(n.type));
  const updateRows = unreadGeneral.filter(n => !needsYou(n.type));
  // The badge total comes from the two unread-count endpoints (mentions are shared with the
  // sidebar and Mentions page). The tab split comes from the complete general list; the read
  // mutations patch lists and counts together.
  const needsCount = (mentionsCount.data?.count ?? 0) + needsRows.length;
  const updatesCount = updateRows.length;
  const total = (mentionsCount.data?.count ?? 0) + (generalCount.data?.count ?? 0);
  const loading = tab === "needs" ? general.isLoading || mentions.isLoading : general.isLoading;
  const failed = tab === "needs" ? general.isError || mentions.isError : general.isError;

  return (
    <Popover onOpenChange={open => { if (!open) setNotice(null); }}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="relative" data-testid="button-notifications"
          aria-label={t("headerBar.bell.trigger", { count: total })}>
          <Bell aria-hidden="true" className={`h-5 w-5 ${total > 0 ? "text-primary" : ""}`} />
          {total > 0 && (
            <Badge variant={needsCount > 0 ? "destructive" : "secondary"} aria-hidden="true"
              className="absolute -top-1 -left-1 h-5 min-w-5 px-1 text-xs flex items-center justify-center"
              data-testid="badge-unread-count">{total > 99 ? "99+" : total}</Badge>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[22rem] max-w-[calc(100vw-1rem)] p-0" align="end">
        <div role="tablist" aria-label={t("headerBar.bell.title")} className="flex border-b">
          {(["needs", "updates"] as const).map(key => {
            const count = key === "needs" ? needsCount : updatesCount;
            const selected = tab === key;
            return (
              <button key={key} type="button" role="tab" aria-selected={selected} aria-controls="bell-panel"
                onClick={() => setTab(key)} data-testid={`tab-bell-${key}`}
                className={`flex flex-1 items-center justify-center gap-2 px-3 py-2.5 text-sm border-b-2 -mb-px transition-colors ${selected ? "border-primary font-semibold text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
                {t(`headerBar.bell.${key === "needs" ? "needsYou" : "updates"}`)}
                {count > 0 && <Badge variant={key === "needs" ? "destructive" : "secondary"} className="h-5 min-w-5 px-1 text-xs justify-center"
                  data-testid={`count-bell-${key}`}>{count > 99 ? "99+" : count}</Badge>}
              </button>
            );
          })}
        </div>
        {tab === "updates" && updateRows.length > 0 && (
          <div className="flex justify-end px-2 pt-1">
            <Button variant="ghost" size="sm" className="h-7 text-xs" data-testid="button-clear-all-updates"
              disabled={clearingAll} onClick={() => void clearAllUpdates(updateRows.map(row => row.id))}>
              {t("headerBar.bell.clearAllUpdates")}
            </Button>
          </div>
        )}
        {notice && <p role="alert" className="p-3 text-sm text-muted-foreground">{t(`mentions.${notice}`)}</p>}
        {tab === "needs" && mentionsCount.isError && <p role="alert" className="p-3 text-sm text-destructive">{t("mentions.countFailed")}</p>}
        <ScrollArea className="h-80">
          <div id="bell-panel" role="tabpanel">
            {loading ? <p className="p-4 text-center text-sm text-muted-foreground">{t("headerBar.bell.loading")}</p>
              : failed ? <p role="alert" className="p-4 text-sm text-destructive">{t("headerBar.bell.loadFailed")}</p>
              : tab === "needs" ? (
                unreadMentions.length + needsRows.length === 0
                  ? <p className="p-8 text-center text-sm text-muted-foreground" data-testid="text-bell-empty">{t("headerBar.bell.emptyNeedsYou")}</p>
                  : <div className="divide-y">
                      {unreadMentions.map(row => (
                        <div key={row.id} className="flex items-start gap-1 pr-2">
                          <div className="flex-1 min-w-0"><MentionRow notification={row} onNotice={setNotice} /></div>
                          <span className="pt-2"><ClearButton id={row.id} label={t("headerBar.bell.clear")} /></span>
                        </div>
                      ))}
                      {needsRows.map(row => <NotificationItem key={row.id} notification={row} />)}
                    </div>
              ) : (
                updateRows.length === 0
                  ? <p className="p-8 text-center text-sm text-muted-foreground" data-testid="text-bell-empty">{t("headerBar.bell.emptyUpdates")}</p>
                  : <div className="divide-y">{updateRows.map(row => <NotificationItem key={row.id} notification={row} />)}</div>
              )}
          </div>
        </ScrollArea>
        <div className="flex border-t divide-x text-xs">
          <Link href="/dashboard/mentions" data-testid="link-view-all-mentions"
            className="flex flex-1 items-center justify-center gap-1 px-3 py-2 text-muted-foreground hover:text-foreground hover-elevate">
            {t("mentions.viewAll")}<ChevronRight aria-hidden="true" className="h-3 w-3" />
          </Link>
          <Link href="/dashboard/notifications" data-testid="link-view-all-notifications"
            className="flex flex-1 items-center justify-center gap-1 px-3 py-2 text-muted-foreground hover:text-foreground hover-elevate">
            {t("headerBar.bell.viewAll")}<ChevronRight aria-hidden="true" className="h-3 w-3" />
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}
