import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { format } from "date-fns";
import { enUS, es } from "date-fns/locale";
import { Copy, Map, Phone, PhoneCall, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { withCustomer } from "@/components/nav/TopbarMenus";
import { copyText } from "@/components/customer/pages/ContactsPage";
import { accessRole } from "../../../../../lib/db/src/accessRole";
import type { CustomerPreview, SearchItem } from "../../../../../lib/db/src/globalSearch";

function Field({ label, children, testId }: { label: string; children: ReactNode; testId: string }) {
  return (
    <div data-testid={testId}>
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="text-sm break-words">{children}</dd>
    </div>
  );
}

export default function CustomerPreviewPanel({ item, go }: { item: SearchItem; go: (href: string) => void }) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const { toast } = useToast();
  const companyId = user!.activeCompanyId;
  const query = useQuery<CustomerPreview>({
    queryKey: ["/api/search/customers", item.id, companyId, user!.id, user!.activeRole],
    queryFn: async ({ signal }) => (await apiRequest("GET", `/api/search/customers/${encodeURIComponent(item.id)}`, undefined,
      { headers: { "X-Company-Id": companyId }, signal })).json(),
    retry: false, staleTime: 0, gcTime: 0,
  });
  const office = ["admin", "office"].includes(accessRole(user!.activeRole));
  const data = query.data;
  if (query.isError && !query.isFetching) return (
    <div className="space-y-3 p-4" role="alert" data-testid="preview-error">
      <p className="text-sm text-destructive">{t("headerBar.search.couldntLoad")}</p>
      <Button size="sm" variant="outline" onClick={() => void query.refetch()}>{t("headerBar.search.tryAgain")}</Button>
    </div>
  );
  if (!data) return (
    <div className="space-y-3 p-4" data-testid="preview-loading" aria-label={t("headerBar.search.loading")}>
      <Skeleton className="h-6 w-3/4" /><Skeleton className="h-4 w-1/2" /><Skeleton className="h-24 w-full" />
    </div>
  );

  const full = data.access === "full";
  const failed = (field: "contract" | "lastContact") => !!data.unavailable?.includes(field);
  const none = <span className="text-muted-foreground">{t("headerBar.search.none")}</span>;
  const couldnt = <span className="text-destructive">{t("headerBar.search.couldntLoad")}</span>;
  const copy = async (phone: string) => {
    const ok = await copyText(phone);
    toast(ok ? { title: t("headerBar.search.copied") } : { title: t("headerBar.search.copyFailed"), variant: "destructive" });
  };
  return (
    <div className="space-y-4 p-4" data-testid="preview-customer">
      <div>
        <h3 className="text-base font-semibold break-words" data-testid="preview-name">{data.name}</h3>
        <p className="text-sm text-muted-foreground break-words">{data.address}</p>
      </div>
      {full && <dl className="space-y-3">
        <Field label={t("headerBar.search.contact")} testId="preview-contact">
          {data.contact ? <>
            <span>{data.contact.name}</span>
            {data.contact.manager && <span className="text-muted-foreground"> · {t("headerBar.search.manager")}</span>}
            {data.contact.phone ? <div className="flex items-center gap-2">
              <a className="inline-flex items-center gap-1.5 font-medium underline underline-offset-2" href={`tel:${data.contact.phone.replace(/[^\d+]/g, "")}`}>
                <Phone aria-hidden="true" className="h-3.5 w-3.5" />{data.contact.phone}
              </a>
              <Button size="sm" variant="ghost" className="h-7 gap-1 px-2" onClick={() => void copy(data.contact!.phone!)} data-testid="button-copy-phone">
                <Copy aria-hidden="true" className="h-3.5 w-3.5" />{t("headerBar.search.copy")}
              </Button>
            </div> : <div>{none}</div>}
          </> : none}
        </Field>
        <Field label={t("headerBar.search.gateCode")} testId="preview-gate">{data.gateCode || none}</Field>
        <Field label={t("headerBar.search.contract")} testId="preview-contract">
          {failed("contract") ? couldnt : data.contract?.length
            ? data.contract.map((term, i) => <div key={i}>
              {term.label} · {t(`headerBar.search.line.${term.line}`)} · {t(`contractAttention.state.${term.state}`)}
            </div>) : none}
        </Field>
        <Field label={t("headerBar.search.openTickets")} testId="preview-tickets">{data.openTickets || none}</Field>
        {(data.lastContact !== undefined || failed("lastContact")) && <Field label={t("headerBar.search.lastContact")} testId="preview-last-contact">
          {failed("lastContact") ? couldnt : data.lastContact
            ? [format(new Date(data.lastContact.at), "PP", { locale: i18n.language.startsWith("es") ? es : enUS }), data.lastContact.person].filter(Boolean).join(" · ")
            : none}
        </Field>}
      </dl>}
      {/* Enter on these buttons must not also open the highlighted result. */}
      <div className="flex flex-wrap gap-2" onKeyDown={e => { if (e.key === "Enter") e.stopPropagation(); }}>
        {full ? <>
          <Button size="sm" onClick={() => go(item.href)} data-testid="button-preview-open">{t("headerBar.search.openCustomer")}</Button>
          {office && !data.isParent && <Button size="sm" variant="outline" className="gap-1" data-testid="button-preview-new-ticket"
            onClick={() => go(withCustomer("/dashboard/tickets/new", data.id))}><Plus aria-hidden="true" className="h-3.5 w-3.5" />{t("headerBar.search.newTicket")}</Button>}
          {office && <Button size="sm" variant="outline" className="gap-1" data-testid="button-preview-log-call"
            onClick={() => go(`/dashboard/customers/${data.id}?log=1`)}><PhoneCall aria-hidden="true" className="h-3.5 w-3.5" />{t("headerBar.search.logCall")}</Button>}
        </> : <Button size="sm" className="gap-1" onClick={() => go(item.href)} data-testid="button-preview-open-map">
          <Map aria-hidden="true" className="h-3.5 w-3.5" />{t("headerBar.search.openMap")}</Button>}
      </div>
    </div>
  );
}
