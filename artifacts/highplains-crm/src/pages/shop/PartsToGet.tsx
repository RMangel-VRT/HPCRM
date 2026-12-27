import { useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { LoadFailed, PageHeader, PartStateChoices } from "@/components/equipment/shopBits";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { SHOP_PATHS, shopFailure, shopRequest, useRefreshShop, useShopQuery, useShopText, type OpenPart } from "@/lib/shop";
import type { PartState } from "../../../../../lib/db/src/equipmentService";

export default function PartsToGet() {
  const { t, money, num, jobTitle } = useShopText();
  const { user } = useAuth();
  const { toast } = useToast();
  const refresh = useRefreshShop();
  const { data: parts, isError } = useShopQuery<OpenPart[]>("/parts");
  const save = useMutation({
    // One at a time, so the last tap is the one that stays.
    scope: { id: "shop-parts" },
    mutationFn: ({ part, state }: { part: OpenPart; state: PartState }) =>
      shopRequest(user?.activeCompanyId, "PATCH", `/jobs/${part.jobId}/parts/${part.id}`, { state }),
    onSuccess: () => toast({ title: t("shop.saved") }),
    onError: error => toast({ title: t("shop.saveFailed"), description: shopFailure(error).message, variant: "destructive" }),
    onSettled: refresh,
  });

  return (
    <div className="space-y-4" data-testid="shop-parts">
      <PageHeader title={t("shop.rail.parts")} subtitle={t("shop.parts.subtitle")} />
      {isError ? <LoadFailed /> : !parts ? <Skeleton className="h-40 w-full" /> : !parts.length ? (
        <p className="text-muted-foreground">{t("shop.parts.none")}</p>
      ) : (
        <Card className="divide-y">
          {parts.map(part => (
            <div key={part.id} className="flex flex-col gap-2 p-3 md:flex-row md:items-center md:justify-between" data-testid={`row-part-${part.id}`}>
              <div className="min-w-0">
                <p className="break-words font-semibold">{part.name}</p>
                <Link href={SHOP_PATHS.job(part.jobId)} className="block break-words text-sm text-muted-foreground hover:underline">
                  {part.unitName}: {jobTitle(part.jobTitle)}
                </Link>
                <p className="text-sm text-muted-foreground">
                  {t("shop.parts.qty")} {num(part.quantity)}
                  {part.unitCostCents != null && ` · ${money(part.unitCostCents)} ${t("shop.parts.each")}`}
                </p>
              </div>
              <PartStateChoices partName={part.name} value={part.state} onPick={state => save.mutate({ part, state })} />
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}
