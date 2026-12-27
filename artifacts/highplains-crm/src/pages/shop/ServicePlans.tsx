import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { LoadFailed, PageHeader } from "@/components/equipment/shopBits";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { parseNumber, shopFailure, shopRequest, useRefreshShop, useShopQuery, useShopText, type ServiceTask } from "@/lib/shop";
import { defaultMeterType, SERVICE_EQUIPMENT_TYPES, type ServiceEquipmentType } from "../../../../../lib/db/src/equipmentService";
import type { EquipmentWithTicketCount } from "@shared/schema";

export default function ServicePlans() {
  const { t, name, num, unit } = useShopText();
  const { data: tasks, isError } = useShopQuery<ServiceTask[]>("/plans");
  const { data: equipment } = useQuery<EquipmentWithTicketCount[]>({ queryKey: ["/api/equipment"] });
  const [editing, setEditing] = useState<ServiceEquipmentType | null>(null);

  const every = (task: ServiceTask, type: ServiceEquipmentType) => [
    task.everyMeter != null && `${num(task.everyMeter)} ${unit(defaultMeterType(type)) || t("shop.plans.meterUnits")}`,
    task.everyMonths != null && t("shop.plans.months", { count: task.everyMonths }),
  ].filter(Boolean).join(` ${t("shop.plans.or")} `);

  return (
    <div className="space-y-4" data-testid="shop-plans">
      <PageHeader title={t("shop.rail.plans")} subtitle={t("shop.plans.subtitle")} />
      {isError ? <LoadFailed /> : !tasks ? <Skeleton className="h-64 w-full" /> : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {SERVICE_EQUIPMENT_TYPES.map(type => {
            const own = tasks.filter(task => task.equipmentType === type);
            const units = equipment?.filter(e => e.equipmentType === type && e.status !== "retired").length ?? 0;
            return (
              <Card key={type} className="space-y-1 p-4" data-testid={`card-plan-${type}`}>
                <div className="flex justify-between gap-2">
                  <h2 className="font-semibold">{t(`equipment.types.${type}`)}</h2>
                  <span className="text-sm text-muted-foreground">{t("shop.plans.units", { count: units })}</span>
                </div>
                {own.map(task => (
                  <div key={task.id} className="flex justify-between gap-3 border-t py-2 text-sm">
                    <span>{name(task.name)}</span>
                    <span className="text-right text-muted-foreground">{every(task, type)}</span>
                  </div>
                ))}
                {!own.length && <p className="border-t py-2 text-sm text-muted-foreground">{t("shop.plans.noTasks")}</p>}
                <Button size="sm" variant="outline" onClick={() => setEditing(type)} data-testid={`button-edit-plan-${type}`}>
                  {t("shop.plans.edit")}
                </Button>
              </Card>
            );
          })}
        </div>
      )}
      <Dialog open={!!editing} onOpenChange={open => { if (!open) setEditing(null); }}>
        <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
          <DialogHeader><DialogTitle>{t("shop.plans.edit")}: {editing && t(`equipment.types.${editing}`)}</DialogTitle></DialogHeader>
          {editing && tasks && (
            <PlanForm type={editing} tasks={tasks.filter(task => task.equipmentType === editing)} close={() => setEditing(null)} />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

interface Row { key: string; id?: string; name: string; storedName: string; everyMeter: string; everyMonths: string }

function PlanForm({ type, tasks, close }: { type: ServiceEquipmentType; tasks: ServiceTask[]; close: () => void }) {
  const { t, name, unit } = useShopText();
  const { user } = useAuth();
  const { toast } = useToast();
  const refresh = useRefreshShop();
  // What the dialog opened with; only real changes are written.
  const [original, setOriginal] = useState(tasks);
  const [rows, setRows] = useState<Row[]>(() => tasks.map(task => ({
    key: task.id, id: task.id, name: name(task.name), storedName: task.name,
    everyMeter: task.everyMeter?.toString() ?? "", everyMonths: task.everyMonths?.toString() ?? "",
  })));
  const metered = defaultMeterType(type) !== "none";
  const patch = (key: string, change: Partial<Row>) => setRows(current => current.map(r => (r.key === key ? { ...r, ...change } : r)));
  const move = (index: number, by: number) => setRows(current => {
    const next = [...current];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    return next;
  });
  const interval = (value: string) => {
    const number = parseNumber(value);
    return number === null || (Number.isInteger(number) && number > 0 && number <= 1_000_000);
  };
  const valid = rows.every(r => r.name.trim() && interval(r.everyMeter) && interval(r.everyMonths)
    && (parseNumber(r.everyMeter) !== null || parseNumber(r.everyMonths) !== null));

  const save = useMutation({
    mutationFn: async () => {
      const company = user?.activeCompanyId;
      for (const task of original) {
        if (!rows.some(r => r.id === task.id)) {
          await shopRequest(company, "DELETE", `/plans/${task.id}`);
          setOriginal(current => current.filter(o => o.id !== task.id));
        }
      }
      for (const [position, row] of rows.entries()) {
        const before = original.find(o => o.id === row.id);
        const values = {
          // An untouched translated name is not written back.
          name: before && row.name === name(row.storedName) ? before.name : row.name.trim(),
          everyMeter: parseNumber(row.everyMeter), everyMonths: parseNumber(row.everyMonths), position,
        };
        if (row.id && before && (Object.keys(values) as (keyof typeof values)[]).every(k => values[k] === before[k])) continue;
        const saved = row.id
          ? await shopRequest<ServiceTask>(company, "PATCH", `/plans/${row.id}`, values)
          : await shopRequest<ServiceTask>(company, "POST", "/plans", { ...values, equipmentType: type });
        // Kept up to date so that saving again after a failure does not add a task twice.
        patch(row.key, { id: saved.id, storedName: saved.name });
        setOriginal(current => [...current.filter(o => o.id !== saved.id), saved]);
      }
    },
    onSuccess: () => { toast({ title: t("shop.saved") }); close(); },
    onError: error => toast({ title: t("shop.saveFailed"), description: shopFailure(error).message, variant: "destructive" }),
    onSettled: refresh,
  });

  return (
    <form className="space-y-3" onSubmit={event => { event.preventDefault(); if (valid && !save.isPending) save.mutate(); }}>
      {rows.map((row, index) => (
        <div key={row.key} className="space-y-2 rounded-md border p-2" data-testid={`row-task-${index}`}>
          <Input value={row.name} maxLength={200} aria-label={t("shop.plans.task")} placeholder={t("shop.plans.task")}
            onChange={e => patch(row.key, { name: e.target.value })} data-testid={`input-task-name-${index}`} />
          <div className="flex flex-wrap items-end gap-2">
            <label className="w-28 text-xs text-muted-foreground">
              {t("shop.plans.every")} {metered ? unit(defaultMeterType(type)) : t("shop.plans.meterUnits")}
              <Input inputMode="numeric" value={row.everyMeter} onChange={e => patch(row.key, { everyMeter: e.target.value })}
                data-testid={`input-task-meter-${index}`} />
            </label>
            <label className="w-28 text-xs text-muted-foreground">
              {t("shop.plans.everyMonths")}
              <Input inputMode="numeric" value={row.everyMonths} onChange={e => patch(row.key, { everyMonths: e.target.value })}
                data-testid={`input-task-months-${index}`} />
            </label>
            <div className="ml-auto flex">
              <Button type="button" size="icon" variant="ghost" disabled={!index} onClick={() => move(index, -1)} aria-label={t("shop.plans.up")}><ArrowUp className="h-4 w-4" /></Button>
              <Button type="button" size="icon" variant="ghost" disabled={index === rows.length - 1} onClick={() => move(index, 1)} aria-label={t("shop.plans.down")}><ArrowDown className="h-4 w-4" /></Button>
              <Button type="button" size="icon" variant="ghost" onClick={() => setRows(current => current.filter(r => r.key !== row.key))}
                aria-label={t("shop.plans.remove")} data-testid={`button-remove-task-${index}`}><Trash2 className="h-4 w-4 text-destructive" /></Button>
            </div>
          </div>
        </div>
      ))}
      <Button type="button" variant="outline" size="sm" data-testid="button-add-task"
        onClick={() => setRows(current => [...current, { key: crypto.randomUUID(), name: "", storedName: "", everyMeter: "", everyMonths: "" }])}>
        <Plus className="mr-2 h-4 w-4" />{t("shop.plans.add")}
      </Button>
      {!valid && <p className="text-sm text-muted-foreground">{t("shop.plans.limit")}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={close}>{t("common.cancel")}</Button>
        <Button type="submit" disabled={!valid || save.isPending} data-testid="button-save-plan">{t("common.save")}</Button>
      </div>
    </form>
  );
}
