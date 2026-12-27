import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useLocation } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { SHOP_PATHS, shopFailure, shopRequest, useRefreshShop, type ShopJobDetail } from "@/lib/shop";

/** Starts the due work for a unit and opens the job. An open service job is opened instead. */
export function useStartService() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const refresh = useRefreshShop();
  return useMutation({
    mutationFn: (equipmentId: string) =>
      shopRequest<ShopJobDetail>(user?.activeCompanyId, "POST", "/jobs/service", { equipmentId }),
    onSuccess: job => { refresh(); navigate(SHOP_PATHS.job(job.id)); },
    onError: error => {
      const failure = shopFailure(error);
      if (failure.code === "SERVICE_JOB_OPEN" && failure.jobId) { navigate(SHOP_PATHS.job(failure.jobId)); return; }
      toast({
        title: t("shop.startFailed"), variant: "destructive",
        description: failure.code === "NO_SERVICE_TASKS" ? t("shop.noServiceTasks") : failure.message,
      });
    },
  });
}
