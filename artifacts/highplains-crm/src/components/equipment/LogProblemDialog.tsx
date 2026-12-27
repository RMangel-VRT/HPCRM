import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { equipmentDescription } from "@/lib/equipmentPresentation";
import { shopFailure, shopRequest, useRefreshShop } from "@/lib/shop";
import type { EquipmentWithTicketCount } from "@shared/schema";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Preselected on a unit's own page. */
  equipmentId?: string;
  onLogged?: () => void;
}

export function LogProblemDialog({ open, onOpenChange, ...props }: Props) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto">
        <DialogHeader><DialogTitle>{t("shop.problem.title")}</DialogTitle></DialogHeader>
        {/* Mounted only while open, so each problem starts blank. */}
        <ProblemForm onOpenChange={onOpenChange} {...props} />
      </DialogContent>
    </Dialog>
  );
}

function ProblemForm({ onOpenChange, equipmentId, onLogged }: Omit<Props, "open">) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { toast } = useToast();
  const refresh = useRefreshShop();
  const [unit, setUnit] = useState(equipmentId ?? "");
  const [title, setTitle] = useState("");
  const [usable, setUsable] = useState("yes");
  const [reporter, setReporter] = useState("");
  const { data: equipment } = useQuery<EquipmentWithTicketCount[]>({ queryKey: ["/api/equipment"] });

  const save = useMutation({
    mutationFn: () => shopRequest(user?.activeCompanyId, "POST", "/jobs", {
      equipmentId: unit, title: title.trim(), canStillBeUsed: usable === "yes", reportedByName: reporter,
    }),
    onSuccess: () => {
      refresh();
      toast({ title: t("shop.problem.added", { name: equipment?.find(e => e.id === unit)?.name ?? "" }) });
      onOpenChange(false);
      onLogged?.();
    },
    onError: error => toast({ title: t("shop.saveFailed"), description: shopFailure(error).message, variant: "destructive" }),
  });

  return (
    <form className="space-y-4" data-testid="form-log-problem"
      onSubmit={event => { event.preventDefault(); if (unit && title.trim() && !save.isPending) save.mutate(); }}>
      <div className="space-y-1.5">
        <Label htmlFor="problem-unit">{t("shop.unitLabel")}</Label>
        <Select value={unit} onValueChange={setUnit}>
          <SelectTrigger id="problem-unit" data-testid="select-problem-unit"><SelectValue placeholder={t("shop.problem.chooseUnit")} /></SelectTrigger>
          <SelectContent>
            {equipment?.filter(e => e.status !== "retired").map(e => (
              <SelectItem key={e.id} value={e.id}>{[e.name, equipmentDescription(e)].filter(Boolean).join(", ")}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="problem-title">{t("shop.problem.what")}</Label>
        <Input id="problem-title" required maxLength={200} value={title} placeholder={t("shop.problem.whatExample")}
          onChange={e => setTitle(e.target.value)} data-testid="input-problem-title" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="problem-usable">{t("shop.problem.usable")}</Label>
        <Select value={usable} onValueChange={setUsable}>
          <SelectTrigger id="problem-usable" data-testid="select-problem-usable"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="yes">{t("shop.problem.keepUsing")}</SelectItem>
            <SelectItem value="no">{t("shop.problem.park")}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="problem-reporter">{t("shop.problem.who")}</Label>
        <Input id="problem-reporter" maxLength={200} value={reporter} onChange={e => setReporter(e.target.value)} data-testid="input-problem-reporter" />
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
        <Button type="submit" disabled={!unit || !title.trim() || save.isPending} data-testid="button-submit-problem">
          {t("shop.problem.add")}
        </Button>
      </div>
    </form>
  );
}
