import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Camera, Check, FileText, Plus, X } from "lucide-react";
import { Link, useLocation, useParams } from "wouter";
import { Choices, Dot, LoadFailed, PageHeader, PART_TONE, PartStateChoices, UnitStatusBadge } from "@/components/equipment/shopBits";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { uploadEquipmentFile } from "@/lib/equipmentUpload";
import {
  parseCents, parseNumber, SHOP_PATHS, shopFailure, shopRequest, useShopQuery, useShopText, worksShop,
  type ScheduleUnit, type ShopJobDetail, type ShopJob as Job, type ShopPart,
} from "@/lib/shop";
import { invalidateEquipmentProjections } from "@/lib/snow";
import { guardLinkClick, unsavedGuard } from "@/lib/unsavedGuard";
import { JOB_SYSTEMS, meterTypeOf, type JobSystem, type NextService, type PartState } from "../../../../../lib/db/src/equipmentService";

interface Detail extends ShopJobDetail { laborRateCents: number | null; reading: number | null }
interface Finished { nextService: NextService | null; followUps: Job[] }
interface NewPart { key: string; name: string; quantity: string; cost: string; state: PartState }
type Call = { method: string; path: string; body?: unknown };

export default function ShopJob() {
  const { id } = useParams<{ id: string }>();
  return <JobPage key={id} id={id!} />;
}

function JobPage({ id }: { id: string }) {
  const { t } = useShopText();
  const { user } = useAuth();
  const { data: job, isError } = useShopQuery<Detail>(`/jobs/${id}`);
  return (
    <div className="space-y-4" data-testid="shop-job">
      <Link href={SHOP_PATHS.shop} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeft className="h-4 w-4" />{t("shop.rail.shop")}
      </Link>
      {job ? <JobView job={job} shop={worksShop(user?.activeRole)} />
        : isError ? <LoadFailed /> : <Skeleton className="h-64 w-full" />}
    </div>
  );
}

function JobView({ job, shop }: { job: Detail; shop: boolean }) {
  const { t, day, num, money, unit: meterUnit, name, jobTitle, note } = useShopText();
  const { user } = useAuth();
  const companyId = user?.activeCompanyId;
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const qc = useQueryClient();
  const open = !["done", "canceled"].includes(job.status);
  const meterType = meterTypeOf(job.unit);
  const { data: schedule } = useShopQuery<ScheduleUnit[]>("/schedule", open);
  const estimate = schedule?.find(u => u.id === job.equipmentId)?.estimate ?? null;

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const [newParts, setNewParts] = useState<NewPart[]>([]);
  const newPartsRef = useRef(newParts);
  newPartsRef.current = newParts;
  const [reading, setReading] = useState("");
  const [invalid, setInvalid] = useState<Set<string>>(new Set());
  const [problem, setProblem] = useState<{ message: string; jump?: boolean } | null>(null);
  const [finished, setFinished] = useState<Finished | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  /** Saves still on their way, and new parts already sent. */
  const pending = useRef(new Set<Promise<boolean>>());
  const sending = useRef(new Set<string>());
  /** A field already on its way is not sent again by Finish. */
  const saving = useRef(new Map<string, { text: string; result: Promise<boolean> }>());

  const jobKey = ["/api/shop", companyId ?? null, `/jobs/${job.id}`];
  const failed = (error: unknown) =>
    toast({ title: t("shop.saveFailed"), description: shopFailure(error).message, variant: "destructive" });
  /** Everything else that shows this job reads again; the job itself takes the server's answer. */
  const refreshOthers = () => {
    void qc.invalidateQueries({ queryKey: ["/api/shop"], predicate: q => q.queryKey[2] !== jobKey[2] });
    invalidateEquipmentProjections(qc);
  };

  // One scope, so quick taps reach the server in the order they were made.
  const call = useMutation({
    scope: { id: `shop-job-${job.id}` },
    mutationFn: ({ method, path, body }: Call) => shopRequest<any>(companyId, method, `/jobs/${job.id}${path}`, body),
  });
  const send = (request: Call) => {
    const result = call.mutateAsync(request).then(
      data => { qc.setQueryData(jobKey, data); refreshOthers(); return true; },
      error => { failed(error); void qc.invalidateQueries({ queryKey: jobKey }); return false; },
    );
    pending.current.add(result);
    void result.finally(() => pending.current.delete(result));
    return result;
  };

  const dirty = open && shop
    ? Object.keys(drafts).length > 0 || newParts.some(p => p.name.trim() || p.cost.trim()) || reading.trim() !== ""
    : Object.keys(drafts).length > 0;
  const leaving = useLeaveGuard(dirty);

  // ── Text fields: saved when left ──────────────────────────────────────────
  const stored = (key: string): string => {
    if (key === "note") return job.note ?? "";
    if (key === "hours") return job.hours?.toString() ?? "";
    if (key === "vendorName") return job.vendorName ?? "";
    if (key === "vendorCost") return job.vendorCostCents == null ? "" : String(job.vendorCostCents / 100);
    const [, partId, field] = key.split(":");
    const part = job.parts.find(p => p.id === partId);
    if (!part) return "";
    if (field === "name") return part.name;
    if (field === "quantity") return String(part.quantity);
    return part.unitCostCents == null ? "" : String(part.unitCostCents / 100);
  };
  const request = (key: string, text: string): Call | null => {
    if (key === "note" || key === "vendorName") return { method: "PATCH", path: "", body: { [key]: text.trim() } };
    if (key === "hours") {
      const hours = parseNumber(text);
      return hours === null || (hours >= 0 && hours <= 9999) ? { method: "PATCH", path: "", body: { hours } } : null;
    }
    const [, partId, field] = key.split(":");
    if (field === "name") return text.trim() ? { method: "PATCH", path: `/parts/${partId}`, body: { name: text.trim() } } : null;
    if (field === "quantity") {
      const quantity = parseNumber(text);
      return quantity !== null && quantity >= 0.01 && quantity <= 999_999
        ? { method: "PATCH", path: `/parts/${partId}`, body: { quantity } } : null;
    }
    const cents = parseCents(text);
    if (cents !== null && !(cents >= 0 && cents <= 100_000_000)) return null;
    return key === "vendorCost" ? { method: "PATCH", path: "", body: { vendorCostCents: cents } }
      : { method: "PATCH", path: `/parts/${partId}`, body: { unitCostCents: cents } };
  };
  const mark = (key: string, bad: boolean) => setInvalid(current => {
    const next = new Set(current);
    if (bad) next.add(key); else next.delete(key);
    return next;
  });
  const commit = (key: string): Promise<boolean> => {
    const text = draftsRef.current[key];
    if (text === undefined) return Promise.resolve(true);
    const drop = () => setDrafts(current => {
      if (current[key] !== text) return current;
      const { [key]: _saved, ...rest } = current;
      return rest;
    });
    mark(key, false);
    if (text === stored(key)) { drop(); return Promise.resolve(true); }
    const next = request(key, text);
    if (!next) { mark(key, true); return Promise.resolve(false); }
    const already = saving.current.get(key);
    if (already?.text === text) return already.result;
    const result = send(next).then(ok => { saving.current.delete(key); if (ok) drop(); return ok; });
    saving.current.set(key, { text, result });
    return result;
  };
  const field = (key: string) => ({
    value: drafts[key] ?? stored(key),
    "aria-invalid": invalid.has(key),
    onChange: (event: { target: { value: string } }) => {
      const value = event.target.value;
      setDrafts(current => ({ ...current, [key]: value }));
    },
    onBlur: () => { void commit(key); },
  });

  // ── New parts: sent once they have a name and the row is left ─────────────
  const commitPart = (key: string): Promise<boolean> => {
    const part = newPartsRef.current.find(p => p.key === key);
    if (!part || sending.current.has(key)) return Promise.resolve(true);
    if (!part.name.trim()) return Promise.resolve(!part.cost.trim());
    const quantity = parseNumber(part.quantity) ?? 1, unitCostCents = parseCents(part.cost);
    const good = quantity >= 0.01 && quantity <= 999_999
      && (unitCostCents === null || (unitCostCents >= 0 && unitCostCents <= 100_000_000));
    mark(key, !good);
    if (!good) return Promise.resolve(false);
    sending.current.add(key);
    return send({ method: "POST", path: "/parts", body: { name: part.name.trim(), quantity, unitCostCents, state: part.state } })
      .then(ok => {
        if (ok) setNewParts(current => current.filter(p => p.key !== key));
        else sending.current.delete(key);
        return ok;
      });
  };

  // ── Finishing ─────────────────────────────────────────────────────────────
  const [finishing, setFinishing] = useState(false);
  const finish = async (confirmJump = false) => {
    setProblem(null);
    setFinishing(true);
    try {
      const saved = await Promise.all([
        ...Object.keys(draftsRef.current).map(commit),
        ...newPartsRef.current.map(p => commitPart(p.key)),
        ...pending.current,
      ]);
      if (saved.includes(false)) { setProblem({ message: t("shop.job.fixFields") }); return; }
      const value = parseNumber(reading);
      if (meterType !== "none" && value === null) { setProblem({ message: t("shop.job.needReading") }); return; }
      if (value !== null && !Number.isFinite(value)) { setProblem({ message: t("shop.notANumber") }); return; }
      const current = qc.getQueryData<Detail>(jobKey) ?? job;
      const unmarked = current.items.filter(item => !item.result).length;
      if (unmarked) { setProblem({ message: t("shop.job.unmarked", { count: unmarked }) }); return; }
      if (current.kind === "repair" && !current.system) { setProblem({ message: t("shop.job.needSystem") }); return; }
      try {
        const result = await call.mutateAsync({
          method: "POST", path: "/finish", body: { reading: value, confirmJump },
        }) as Finished & { job: Detail };
        setReading("");
        setFinished(result);
        qc.setQueryData(jobKey, result.job);
        refreshOthers();
      } catch (error) {
        const failure = shopFailure(error);
        const last = estimate ? num(estimate.last.value) : "";
        const message = failure.code === "READING_JUMP" ? t("shop.meter.jump", { name: job.unit.name, last })
          : failure.code === "READING_BELOW_LAST" ? t("shop.meter.below", { name: job.unit.name, last })
          : failure.message;
        setProblem({ message, jump: failure.code === "READING_JUMP" });
        void qc.invalidateQueries({ queryKey: jobKey });
      }
    } finally { setFinishing(false); }
  };

  const attach = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        // Office only adds bills. From the shop, a picture is a job photo.
        const photo = shop && (file.type.startsWith("image/") || /\.hei[cf]$/i.test(file.name));
        await uploadEquipmentFile(companyId, job.equipmentId, file, { jobId: job.id, documentKind: photo ? "photo" : "invoice" });
      }
      toast({ title: t("equipment.fileUploaded") });
    } catch (error) {
      toast({ title: t("equipment.uploadFailed"), description: shopFailure(error).message, variant: "destructive" });
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
      void qc.invalidateQueries({ queryKey: jobKey });
    }
  };

  const header = (actions?: ReactNode) => (
    <PageHeader title={jobTitle(job.title)} actions={actions} subtitle={
      `${[job.unit.name, job.unit.description].filter(Boolean).join(", ")} · ${t("shop.job.number")} ${job.jobNumber}`
      + (job.reportedByName ? ` · ${t("shop.job.reportedBy")} ${job.reportedByName}` : "")
    } />
  );

  const fileList = (
    <div className="space-y-2">
      {job.files.map(file => (
        <a key={file.id} href={file.storagePath} target="_blank" rel="noopener noreferrer"
          className="flex items-center gap-2 rounded-md border p-2 text-sm hover:bg-muted" data-testid={`link-file-${file.id}`}>
          <FileText className="h-4 w-4 shrink-0" />
          <span className="min-w-0 break-all">{file.fileName}</span>
          {file.documentKind && <span className="ml-auto shrink-0 text-muted-foreground">{t(`shop.fileKinds.${file.documentKind}`)}</span>}
        </a>
      ))}
    </div>
  );
  const attachButton = (label: string) => (
    <>
      <input ref={fileInput} type="file" multiple className="hidden" data-testid="input-job-file"
        accept="image/*,.heic,.heif,.pdf" onChange={event => { void attach(event.target.files); }} />
      <Button type="button" variant="outline" className="w-full" disabled={uploading} onClick={() => fileInput.current?.click()}
        data-testid="button-attach">
        <Camera className="mr-2 h-4 w-4" />{uploading ? t("shop.job.uploading") : label}
      </Button>
    </>
  );

  const moneyField = (key: string, label: string) => (
    <label className="block space-y-1 text-sm font-medium">
      {label}
      <Input inputMode="decimal" placeholder="$0" {...field(key)} data-testid={`input-${key}`} />
    </label>
  );
  const vendorField = (
    <label className="block space-y-1 text-sm font-medium">
      {t("shop.job.outsideShop")}
      <Input maxLength={200} placeholder={t("shop.job.whoDid")} {...field("vendorName")} data-testid="input-vendorName" />
    </label>
  );
  const total = (label: string) => (
    <div className="flex justify-between font-semibold"><span>{label}</span><span data-testid="text-job-total">{money(job.totalCents)}</span></div>
  );

  let body: ReactNode;
  if (job.status === "canceled") {
    body = <>{header()}<Card className="p-4"><Dot tone="danger">{t("shop.job.canceled")}</Dot>{job.note && <p className="mt-2 whitespace-pre-wrap text-sm">{note(job.note)}</p>}</Card></>;
  } else if (job.status === "done") {
    const line = (label: ReactNode, value: ReactNode, key?: string) => (
      <div key={key} className="flex justify-between gap-4 text-sm"><dt className="text-muted-foreground">{label}</dt><dd className="text-right">{value}</dd></div>
    );
    body = (
      <>
        {finished && <FinishedNotice job={job} finished={finished} />}
        {header()}
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <Card className="space-y-2 p-4" data-testid="card-what-was-done">
            <h2 className="font-semibold">{t("shop.job.whatWasDone")}</h2>
            <dl className="space-y-1">
              {line(t("shop.finished"), day(job.finishedOn!))}
              {line(t("shop.history.doneBy"), job.vendorName || t("shop.ourShop"))}
              {job.reading != null && line(t("shop.job.reading"), `${num(job.reading)} ${meterUnit(meterType)}`)}
              {job.parts.map(part => line(part.name, money(Math.round(part.quantity * (part.unitCostCents ?? 0))), part.id))}
              {!!job.hours && line(`${t("shop.job.shopTime")}, ${num(job.hours)} ${t("shop.unit.hours")}`,
                money(Math.round(job.hours * (job.laborRateCents ?? 0))))}
              {!!job.vendorCostCents && line(t("shop.job.outsideInvoice"), money(job.vendorCostCents))}
            </dl>
            {total(t("shop.job.total"))}
            {job.note && <p className="whitespace-pre-wrap text-sm">{note(job.note)}</p>}
          </Card>
          <div className="space-y-4">
            <Card className="space-y-3 p-4" data-testid="card-outside-invoice">
              <h2 className="font-semibold">{t("shop.job.outsideCard")}</h2>
              {vendorField}
              {moneyField("vendorCost", t("shop.job.invoiceTotal"))}
              {attachButton(t("shop.job.attachInvoice"))}
              {fileList}
            </Card>
            <Button asChild variant="outline"><Link href={SHOP_PATHS.unit(job.equipmentId)}>{t("shop.job.openUnit")} {job.unit.name}</Link></Button>
          </div>
        </div>
      </>
    );
  } else if (!shop) {
    body = (
      <>
        {header(<Dot tone={job.status === "waiting_parts" ? "warning" : "info"} testId="text-job-state">{t(`shop.status.${job.status}`)}</Dot>)}
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <div className="space-y-4">
            <Card className="space-y-2 p-4">
              <h2 className="font-semibold">{t("shop.job.fromShop")}</h2>
              <p className="whitespace-pre-wrap text-sm">{job.note ? note(job.note) : t("shop.job.noNotes")}</p>
              <p className="text-sm text-muted-foreground">{t("shop.opened")} {day(job.openedOn)}</p>
              <div className="flex flex-wrap items-center gap-2 text-sm">{t("shop.job.unitIs")} <UnitStatusBadge status={job.unit.status} /></div>
              {job.unit.snowRole && <p className="text-sm">{t("shop.signal.snow")}: {t(`snow.roles.${job.unit.snowRole}`)}</p>}
            </Card>
            <Card className="space-y-2 p-4">
              <h2 className="font-semibold">{t("shop.job.parts")}</h2>
              {job.parts.map(part => (
                <div key={part.id} className="flex items-center justify-between gap-2 border-t pt-2 text-sm">
                  <span>{part.name}<span className="block text-muted-foreground">{num(part.quantity)}{part.unitCostCents != null && ` × ${money(part.unitCostCents)}`}</span></span>
                  <Dot tone={PART_TONE[part.state]}>{t(`shop.parts.states.${part.state}`)}</Dot>
                </div>
              ))}
              {!job.parts.length && <p className="text-sm text-muted-foreground">{t("shop.job.noParts")}</p>}
            </Card>
          </div>
          <Card className="space-y-3 p-4" data-testid="card-outside-invoice">
            <h2 className="font-semibold">{t("shop.job.outsideCard")}</h2>
            {vendorField}
            {moneyField("vendorCost", t("shop.job.invoiceTotal"))}
            {attachButton(t("shop.job.attachInvoice"))}
            {fileList}
            {total(t("shop.job.costSoFar"))}
            <p className="text-sm text-muted-foreground">{t("shop.job.officeHelp")}</p>
          </Card>
        </div>
      </>
    );
  } else {
    const checks = (kind: "service" | "check") => job.items.filter(item => item.kind === kind);
    const checkCard = (kind: "service" | "check", title: string) => checks(kind).length > 0 && (
      <Card className="p-4" data-testid={`card-items-${kind}`}>
        <h2 className="mb-1 font-semibold">{title}</h2>
        {checks(kind).map(item => (
          <div key={item.id} className="flex items-center justify-between gap-2 border-t py-2" data-testid={`row-item-${item.id}`}>
            <span className="min-w-0 text-sm">{name(item.label)}</span>
            <Choices label={name(item.label)} value={item.result}
              options={kind === "service"
                ? [{ value: "done" as const, label: t("shop.job.done"), tone: "success" as const }, { value: "skipped" as const, label: t("shop.job.skip"), tone: "warning" as const }]
                : [{ value: "good" as const, label: t("shop.job.good"), tone: "success" as const }, { value: "needs_work" as const, label: t("shop.job.needsWork"), tone: "danger" as const }]}
              onPick={result => { void send({ method: "PATCH", path: `/items/${item.id}`, body: { result: item.result === result ? null : result } }); }} />
          </div>
        ))}
      </Card>
    );
    const partRow = (key: string, inputs: { name: object; quantity: object; cost: object }, choices: ReactNode, onRemove: () => void, partName: string) => (
      <>
        <div className="flex gap-2">
          <Input placeholder={t("shop.job.part")} aria-label={t("shop.job.part")} maxLength={200} {...inputs.name} data-testid={`input-part-name-${key}`} />
          <Button type="button" size="icon" variant="ghost" className="shrink-0" onMouseDown={e => e.preventDefault()} onClick={onRemove}
            aria-label={`${t("shop.job.removePart")} ${partName}`}><X className="h-4 w-4" /></Button>
        </div>
        <div className="flex gap-2">
          <Input className="w-20 shrink-0" inputMode="decimal" aria-label={t("shop.parts.qty")} {...inputs.quantity} data-testid={`input-part-quantity-${key}`} />
          <Input inputMode="decimal" placeholder={t("shop.job.priceEach")} aria-label={t("shop.job.priceEach")} {...inputs.cost} data-testid={`input-part-cost-${key}`} />
        </div>
        {choices}
      </>
    );
    body = (
      <>
        {header(
          <Choices label={t("shop.job.where")} value={job.status === "next" ? null : job.status as "in_shop" | "waiting_parts"}
            options={[{ value: "in_shop", label: t("shop.status.in_shop") }, { value: "waiting_parts", label: t("shop.status.waiting_parts"), tone: "warning" }]}
            onPick={status => { if (status !== job.status) void send({ method: "POST", path: "/status", body: { status } }); }} />,
        )}
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <div className="space-y-4">
            {meterType !== "none" && (
              <Card className="space-y-2 p-4">
                <Label htmlFor="job-reading">{t(`shop.job.${meterType === "miles" ? "odometer" : "hourMeter"}`)}</Label>
                <Input id="job-reading" inputMode="decimal" value={reading} data-testid="input-job-reading"
                  placeholder={estimate ? `${t("shop.schedule.estimated")} ${num(estimate.value)}` : ""}
                  onChange={e => { setReading(e.target.value); setProblem(null); }} />
                <p className="text-sm text-muted-foreground">
                  {estimate ? `${t("shop.job.lastReading")} ${num(estimate.last.value)} · ${day(estimate.last.readOn)}` : t("shop.meter.noReading")}
                </p>
              </Card>
            )}
            {checkCard("service", t("shop.job.serviceDue"))}
            {checkCard("check", t("shop.job.lookOver"))}
          </div>
          <div className="space-y-4">
            <Card className="space-y-2 p-4" data-testid="card-parts">
              <div className="flex items-center justify-between">
                <h2 className="font-semibold">{t("shop.job.parts")}</h2>
                <Button type="button" size="sm" variant="outline" data-testid="button-add-part"
                  onClick={() => setNewParts(current => [...current, { key: crypto.randomUUID(), name: "", quantity: "1", cost: "", state: "here" }])}>
                  <Plus className="mr-1 h-4 w-4" />{t("common.add")}
                </Button>
              </div>
              {job.parts.map((part: ShopPart) => (
                <div key={part.id} className="space-y-2 border-t pt-2" data-testid={`row-part-${part.id}`}>
                  {partRow(part.id,
                    { name: field(`part:${part.id}:name`), quantity: field(`part:${part.id}:quantity`), cost: field(`part:${part.id}:cost`) },
                    <PartStateChoices partName={part.name} value={part.state}
                      onPick={state => { void send({ method: "PATCH", path: `/parts/${part.id}`, body: { state } }); }} />,
                    () => {
                      setDrafts(current => Object.fromEntries(Object.entries(current).filter(([k]) => !k.startsWith(`part:${part.id}:`))));
                      void send({ method: "DELETE", path: `/parts/${part.id}` });
                    }, part.name)}
                </div>
              ))}
              {newParts.map(part => {
                const set = (key: "name" | "quantity" | "cost") => ({
                  value: part[key], "aria-invalid": invalid.has(part.key),
                  onChange: (e: { target: { value: string } }) => {
                    const value = e.target.value;
                    setNewParts(current => current.map(p => (p.key === part.key ? { ...p, [key]: value } : p)));
                  },
                });
                return (
                  <div key={part.key} className="space-y-2 border-t pt-2" data-testid="row-new-part"
                    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) void commitPart(part.key); }}>
                    {partRow("new", { name: { ...set("name"), autoFocus: true }, quantity: set("quantity"), cost: set("cost") },
                      // Keeps the typing focus, so the choice is part of the row when it saves.
                      <div onMouseDown={e => e.preventDefault()}>
                        <PartStateChoices partName={part.name} value={part.state}
                          onPick={state => setNewParts(current => current.map(p => (p.key === part.key ? { ...p, state } : p)))} />
                      </div>,
                      () => setNewParts(current => current.filter(p => p.key !== part.key)), part.name)}
                  </div>
                );
              })}
              {!job.parts.length && !newParts.length && <p className="text-sm text-muted-foreground">{t("shop.job.noneYet")}</p>}
            </Card>
            <Card className="space-y-3 p-4">
              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1 text-sm font-medium">
                  {t("shop.job.hours")}
                  <Input inputMode="decimal" placeholder="0" {...field("hours")} data-testid="input-hours" />
                </label>
                {moneyField("vendorCost", t("shop.job.outsideInvoice"))}
              </div>
              {(!!parseNumber(drafts.vendorCost ?? stored("vendorCost")) || !!(drafts.vendorName ?? job.vendorName)) && vendorField}
              {job.kind === "repair" && (
                <div className="space-y-1">
                  <Label htmlFor="job-system">{t("shop.job.system")}</Label>
                  <Select value={job.system ?? ""}
                    onValueChange={system => { setProblem(null); void send({ method: "PATCH", path: "", body: { system: system as JobSystem } }); }}>
                    <SelectTrigger id="job-system" data-testid="select-system"><SelectValue placeholder={t("shop.job.chooseSystem")} /></SelectTrigger>
                    <SelectContent>{JOB_SYSTEMS.map(s => <SelectItem key={s} value={s}>{t(`shop.systems.${s}`)}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              )}
              <label className="block space-y-1 text-sm font-medium">
                {t("shop.job.notes")}
                <Textarea rows={3} maxLength={4000} {...field("note")} data-testid="input-note" />
              </label>
              {attachButton(t("shop.job.attach"))}
              {fileList}
              {total(t("shop.job.total"))}
              {problem && (
                <div role="alert" className="space-y-2 text-sm text-destructive" data-testid="text-finish-problem">
                  <p>{problem.message}</p>
                  {problem.jump && <Button type="button" size="sm" variant="outline" disabled={finishing} onClick={() => { void finish(true); }}
                    data-testid="button-confirm-jump">{t("shop.meter.confirm")}</Button>}
                </div>
              )}
              <Button type="button" className="w-full" disabled={finishing} onClick={() => { void finish(); }} data-testid="button-finish-job">
                <Check className="mr-2 h-4 w-4" />{t("shop.job.finish")}
              </Button>
              <Button type="button" variant="ghost" size="sm" className="w-full text-muted-foreground" onClick={() => setCancelling(true)}
                data-testid="button-cancel-job">{t("shop.job.cancel")}</Button>
            </Card>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      {body}
      <Dialog open={cancelling} onOpenChange={setCancelling}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>{t("shop.job.cancel")}</DialogTitle></DialogHeader>
          <CancelForm close={() => setCancelling(false)} confirm={async reason => {
            if (!(await send({ method: "POST", path: "/cancel", body: { reason } }))) return;
            unsavedGuard.setDirty(false);
            navigate(SHOP_PATHS.shop);
          }} />
        </DialogContent>
      </Dialog>
      <AlertDialog open={!!leaving.pending}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("shop.job.unsavedTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("shop.job.unsavedText")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={leaving.stay}>{t("shop.job.stay")}</AlertDialogCancel>
            <AlertDialogAction onClick={leaving.leave}>{t("shop.job.leave")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function CancelForm({ close, confirm }: { close: () => void; confirm: (reason: string) => Promise<void> }) {
  const { t } = useShopText();
  const [reason, setReason] = useState("");
  return (
    <form className="space-y-3" onSubmit={e => { e.preventDefault(); if (reason.trim()) void confirm(reason.trim()).then(close); }}>
      <label className="block space-y-1 text-sm font-medium">
        {t("shop.job.reason")}
        <Input required maxLength={500} value={reason} onChange={e => setReason(e.target.value)} data-testid="input-cancel-reason" />
      </label>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={close}>{t("shop.job.keep")}</Button>
        <Button type="submit" variant="destructive" disabled={!reason.trim()} data-testid="button-confirm-cancel">{t("shop.job.cancel")}</Button>
      </div>
    </form>
  );
}

function FinishedNotice({ job, finished }: { job: Detail; finished: Finished }) {
  const { t, day, num, name, jobTitle, unit: meterUnit } = useShopText();
  const next = finished.nextService;
  // Finish is at the bottom of a long page on a phone; bring the result into view.
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => { card.current?.scrollIntoView?.({ block: "nearest" }); }, []);
  const at = next?.tasks.find(task => task.dueAt !== null)?.dueAt;
  return (
    <Card ref={card} className="space-y-1 border-[hsl(var(--success))] p-4 text-sm" data-testid="notice-finished">
      <p className="font-semibold">{job.unit.name} {t("shop.job.updated")}</p>
      {next && (
        <p>
          {t("shop.job.nextService")} {next.state === "overdue" ? t("shop.job.stillDue") : day(next.dueDate)}
          {at ? ` ${t("shop.plans.or")} ${num(at)} ${meterUnit(meterTypeOf(job.unit))}` : ""}: {next.tasks.map(task => name(task.name)).join(", ")}.
        </p>
      )}
      {finished.followUps.length > 0 && (
        <p>
          {t("shop.job.opened")}{" "}
          {finished.followUps.map((follow, i) => (
            <span key={follow.id}>{i > 0 && ", "}<Link href={SHOP_PATHS.job(follow.id)} className="underline">{jobTitle(follow.title)}</Link></span>
          ))}
        </p>
      )}
    </Card>
  );
}

/** Warns before typed text that has not been saved is left behind. */
function useLeaveGuard(dirty: boolean) {
  const [, navigate] = useLocation();
  useEffect(() => { unsavedGuard.setDirty(dirty, { protectHistory: true }); }, [dirty]);
  useEffect(() => () => unsavedGuard.setDirty(false), []);
  useEffect(() => {
    document.addEventListener("click", guardLinkClick as never, true);
    return () => document.removeEventListener("click", guardLinkClick as never, true);
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [dirty]);
  const pending = useSyncExternalStore(unsavedGuard.subscribe, unsavedGuard.getPending, () => null);
  return {
    pending,
    stay: () => unsavedGuard.clearPending(),
    leave: () => {
      const href = pending, replace = unsavedGuard.isHistoryPending();
      unsavedGuard.setDirty(false);
      unsavedGuard.clearPending();
      if (href) navigate(href, replace ? { replace: true } : undefined);
    },
  };
}
