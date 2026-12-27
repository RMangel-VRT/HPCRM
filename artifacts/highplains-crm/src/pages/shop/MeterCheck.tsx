import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { LoadFailed, PageHeader } from "@/components/equipment/shopBits";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { equipmentDescription } from "@/lib/equipmentPresentation";
import {
  daysUntil, parseNumber, shopFailure, shopRequest, useRefreshShop, useShopQuery, useShopText, type MeterCheck as Check_,
} from "@/lib/shop";

export default function MeterCheck() {
  const { t, day, num, unit } = useShopText();
  const { user } = useAuth();
  const { toast } = useToast();
  const refresh = useRefreshShop();
  const { data, isError } = useShopQuery<Check_>("/meter-check");
  const [values, setValues] = useState<Record<string, string>>({});
  /** The row the server asked about: a jump to confirm, or a value it refused. */
  const [problem, setProblem] = useState<{ equipmentId?: string; jump: boolean; message: string } | null>(null);
  const entered = Object.entries(values).filter(([, value]) => value.trim() !== "");

  const save = useMutation({
    mutationFn: (confirmJump: boolean) => shopRequest<{ readingCount: number }>(user?.activeCompanyId, "POST", "/meter-check", {
      readings: entered.map(([equipmentId, value]) => ({ equipmentId, value: parseNumber(value) })), confirmJump,
    }),
    onSuccess: result => {
      setValues({});
      setProblem(null);
      refresh();
      toast({ title: t("shop.meter.saved", { count: result.readingCount }) });
    },
    onError: error => {
      const failure = shopFailure(error);
      const row = data?.units.find(u => u.id === failure.equipmentId);
      const last = row?.lastReading ? num(row.lastReading.value) : "";
      const message = row && failure.code === "READING_JUMP" ? t("shop.meter.jump", { name: row.name, last })
        : row && failure.code === "READING_BELOW_LAST" ? t("shop.meter.below", { name: row.name, last })
        : failure.message;
      setProblem({ equipmentId: failure.equipmentId, jump: failure.code === "READING_JUMP", message });
      toast({ title: t("shop.meter.notSaved"), description: message, variant: "destructive" });
    },
  });

  const submit = (confirmJump: boolean) => {
    const bad = entered.find(([, value]) => !Number.isFinite(parseNumber(value)));
    if (bad) { setProblem({ equipmentId: bad[0], jump: false, message: t("shop.notANumber") }); return; }
    if (!entered.length) { toast({ title: t("shop.meter.enterOne"), variant: "destructive" }); return; }
    save.mutate(confirmJump);
  };

  const dueIn = data ? daysUntil(data.nextDueOn) : 0;

  return (
    <div className="max-w-2xl space-y-4" data-testid="shop-meter-check">
      <PageHeader title={t("shop.meter.title")} subtitle={t("shop.meter.subtitle")} />
      {isError ? <LoadFailed /> : !data ? <Skeleton className="h-64 w-full" /> : (
        <>
          <Card className="p-3 text-sm">
            <b>{dueIn < 0 ? t("shop.due.overdue", { count: -dueIn }) : dueIn === 0 ? t("shop.due.today") : `${t("shop.meter.next")} ${day(data.nextDueOn)}`}.</b>{" "}
            {data.lastCheck ? `${t("shop.meter.lastDone")} ${day(data.lastCheck.doneOn)}.` : t("shop.meter.never")}
          </Card>
          <form onSubmit={event => { event.preventDefault(); submit(false); }}>
            <Card className="divide-y">
              {data.units.map(row => (
                <div key={row.id} className="space-y-2 p-3" data-testid={`row-meter-${row.id}`}>
                  <div className="flex items-center gap-3">
                    <label htmlFor={`reading-${row.id}`} className="min-w-0 flex-1">
                      <span className="block font-semibold">{row.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {[equipmentDescription(row), row.lastReading ? `${t("shop.meter.last")} ${num(row.lastReading.value)}` : t("shop.meter.noReading")]
                          .filter(Boolean).join(". ")}
                      </span>
                    </label>
                    <Input id={`reading-${row.id}`} inputMode="decimal" className="w-32 shrink-0"
                      placeholder={row.estimate ? `${t("shop.about")} ${num(row.estimate.value)}` : ""}
                      value={values[row.id] ?? ""} data-testid={`input-reading-${row.id}`}
                      aria-invalid={problem?.equipmentId === row.id}
                      onChange={event => {
                        setValues(current => ({ ...current, [row.id]: event.target.value }));
                        if (problem?.equipmentId === row.id) setProblem(null);
                      }} />
                    <span className="w-5 shrink-0 text-sm text-muted-foreground">{unit(row.meterType)}</span>
                  </div>
                  {problem?.equipmentId === row.id && (
                    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
                      <span>{problem.message}</span>
                      {problem.jump && (
                        <Button type="button" size="sm" variant="outline" disabled={save.isPending} onClick={() => submit(true)}
                          data-testid="button-confirm-jump">
                          {t("shop.meter.confirm")}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              ))}
              {!data.units.length && <p className="p-3 text-sm text-muted-foreground">{t("shop.meter.noUnits")}</p>}
              <div className="p-3">
                <Button type="submit" className="w-full" disabled={save.isPending || !data.units.length} data-testid="button-save-readings">
                  <Check className="mr-2 h-4 w-4" />{t("shop.meter.save")}
                </Button>
              </div>
            </Card>
          </form>
          <p className="text-sm text-muted-foreground">{t("shop.meter.blank")}</p>
          {data.stored.length > 0 && (
            <p className="text-sm text-muted-foreground" data-testid="text-stored-mowers">
              {t("shop.meter.stored")} {data.stored.map(row => row.name).join(", ")}.
            </p>
          )}
        </>
      )}
    </div>
  );
}
