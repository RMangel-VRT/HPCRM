import { Redirect, useRoute } from "wouter";
import { LoadFailed } from "@/components/equipment/shopBits";
import { Skeleton } from "@/components/ui/skeleton";
import { SHOP_PATHS, shopFailure, useShopQuery } from "@/lib/shop";

/** Saved links to an old equipment ticket open the shop job it was copied to. */
export default function LegacyEquipmentTicketRedirect() {
  const [, params] = useRoute("/dashboard/equipment-tickets/:id");
  const { data, error } = useShopQuery<{ jobId: string }>(`/legacy-tickets/${encodeURIComponent(params?.id ?? "")}`, !!params?.id);
  if (data) return <Redirect to={SHOP_PATHS.job(data.jobId)} replace />;
  if (!error) return <Skeleton className="h-64 w-full" />;
  // No job for this link, such as a ticket that was deleted before the cutover.
  return shopFailure(error).status === 404 ? <Redirect to={SHOP_PATHS.shop} replace /> : <LoadFailed />;
}
