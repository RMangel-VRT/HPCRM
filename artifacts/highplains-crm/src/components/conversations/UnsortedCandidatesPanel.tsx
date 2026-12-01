import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Inbox, ArrowDownLeft, ChevronRight, ChevronDown, UserCheck } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import type { UnsortedEmail } from "@shared/schema";
import { queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useCustomerScope } from "@/lib/customerScope";

// ── Unsorted Candidates Panel ────────────────────────────────────────────────
// Shows unsorted emails where this customer is a routing candidate
export function UnsortedCandidatesPanel({ customerId }: { customerId: string }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const scope = useCustomerScope();

  const { data: candidates = [], isLoading } = useQuery<UnsortedEmail[]>({
    queryKey: ["/api/unsorted-emails", "candidate", customerId, ...scope.scope],
    queryFn: async ({ signal }) => {
      try {
        return await scope.getJson<UnsortedEmail[]>(`/api/unsorted-emails?candidateCustomerId=${encodeURIComponent(customerId)}&status=pending&limit=20`, signal);
      } catch { return []; }
    },
    staleTime: 30_000,
    enabled: open && scope.enabled,
  });

  const routeMutation = useMutation({
    mutationFn: (emailId: string) =>
      scope.request("POST", `/api/unsorted-emails/${encodeURIComponent(emailId)}/route`, { customerId }),
    onSuccess: () => {
      toast({ title: t("emailTracking.routedSuccessfully") });
      queryClient.invalidateQueries({ queryKey: ["/api/unsorted-emails"] });
      queryClient.invalidateQueries({ queryKey: ["/api/unsorted-emails", "candidate", customerId] });
      // Also refresh the communications list for this customer
      queryClient.invalidateQueries({ queryKey: ["/api/customers", customerId, "communications"] });
      queryClient.invalidateQueries({ queryKey: ["/api/conversations"] });
    },
    onError: () => toast({ title: t("emailTracking.routeEmailError"), variant: "destructive" }),
  });

  return (
    <Card className="rounded-[10px]" data-testid="card-unsorted-candidates">
      <CardHeader className="pb-2 pt-3 px-4">
        <button
          type="button"
          aria-expanded={open}
          className="flex w-full items-center gap-2 text-left"
          onClick={() => setOpen(!open)}
          data-testid="button-unsorted-candidates-toggle"
        >
          {open ? <ChevronDown className="w-4 h-4 text-muted-foreground" /> : <ChevronRight className="w-4 h-4 text-muted-foreground" />}
          <CardTitle className="text-sm font-medium">{t("emailTracking.unsortedCandidates")}</CardTitle>
          <Inbox className="w-3.5 h-3.5 text-muted-foreground" />
        </button>
      </CardHeader>
      {open && (
        <CardContent className="px-4 pb-3 pt-0">
          {isLoading ? (
            <div className="space-y-2">
              {[1, 2].map(i => <div key={i} className="h-10 bg-muted animate-pulse rounded-md" />)}
            </div>
          ) : candidates.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="text-unsorted-candidates-empty">
              {t("emailTracking.unsortedCandidatesEmpty")}
            </p>
          ) : (
            <div className="space-y-2">
              {candidates.map(email => (
                <div
                  key={email.id}
                  className="flex items-start gap-3 rounded-md border bg-muted/30 px-3 py-2"
                  data-testid={`card-unsorted-candidate-${email.id}`}
                >
                  <ArrowDownLeft className="w-3.5 h-3.5 text-blue-500 mt-0.5 shrink-0" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">{email.subject}</p>
                    <p className="text-xs text-muted-foreground truncate">
                      {email.fromName ? `${email.fromName} <${email.fromAddress}>` : email.fromAddress}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {email.receivedAt ? formatDistanceToNow(new Date(email.receivedAt), { addSuffix: true }) : ""}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1 shrink-0 text-xs"
                    disabled={routeMutation.isPending}
                    onClick={() => routeMutation.mutate(email.id)}
                    data-testid={`button-route-candidate-${email.id}`}
                  >
                    <UserCheck className="w-3 h-3" />
                    {t("emailTracking.routeAsCustomer")}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      )}
    </Card>
  );
}
