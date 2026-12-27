import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft, Edit2, FileText, Image as ImageIcon, Loader2, Trash2, Upload } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useParams, useSearch } from "wouter";
import { LogProblemDialog } from "@/components/equipment/LogProblemDialog";
import { Dot, DueLabel, LoadFailed, PageHeader, UnitStatusBadge } from "@/components/equipment/shopBits";
import { UnitJobHistory, UnitOpenJobs } from "@/components/equipment/UnitJobs";
import { useStartService } from "@/components/equipment/useStartService";
import { Expiry, FactCard, Muted, Rows, typeIcon } from "@/components/equipment/office/bits";
import { RenewDialog, RetireDialog, TollButton } from "@/components/equipment/office/dialogs";
import { FieldDialog, type FieldDef } from "@/components/equipment/office/FieldDialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { isOffice, patchUnit, useEquipmentQuery, useEquipmentWrite, useReasonText, type UnitSummary } from "@/lib/equipmentOffice";
import { equipmentDateInput, equipmentDescription } from "@/lib/equipmentPresentation";
import { EQUIPMENT_FILE_ACCEPT, uploadEquipmentFile } from "@/lib/equipmentUpload";
import { apiRequest } from "@/lib/queryClient";
import { SHOP_PATHS, useShopQuery, useShopText, worksShop, type ShopBoard } from "@/lib/shop";
import { companyHeaders } from "@/lib/snow";
import { BaselineForm } from "@/pages/shop/ServiceSchedule";
import { SNOW_ROLES, type Equipment, type EquipmentFile, type User } from "@shared/schema";
import { accessRole } from "../../../../lib/db/src/accessRole";
import {
  EQUIPMENT_DOCUMENT_KINDS, SERVICE_EQUIPMENT_TYPES, SHOP_OPINIONS, type EquipmentDocumentKind,
} from "../../../../lib/db/src/equipmentService";
import { isPlated } from "../../../../lib/db/src/equipmentReports";

const TABS = ["overview", "paperwork", "service", "files"] as const;
type Tab = typeof TABS[number];
/** Which card's dialog is open. */
type Card = "unit" | "registration" | "toll" | "purchase" | "identification" | "fuel" | "opinion";
type Linked = { id: string; title: string; completedAt: string | null };
type Settings = {
  autoPolicyCarrier: string | null; autoPolicyNumber: string | null;
  policyDocument: { name: string; expiresOn: string | null } | null;
};

export default function EquipmentDetail() {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const [, navigate] = useLocation();
  const search = useSearch();
  const { toast } = useToast();
  const { user } = useAuth();
  const { num, money, day, name: taskName, unit: meterUnit } = useShopText();
  const reason = useReasonText();
  const office = isOffice(user?.activeRole);
  const admin = accessRole(user?.activeRole ?? "") === "admin";
  const shop = worksShop(user?.activeRole);
  const companyId = user?.activeCompanyId;

  const [editing, setEditing] = useState<Card | null>(null);
  const [logging, setLogging] = useState(false);
  const [renewing, setRenewing] = useState(false);
  const [retiring, setRetiring] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [baseline, setBaseline] = useState<UnitSummary["tasks"][number] | null>(null);
  const [fileKind, setFileKind] = useState<EquipmentDocumentKind>("other");
  const [fileToDelete, setFileToDelete] = useState<EquipmentFile | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);

  const requested = new URLSearchParams(search).get("tab") as Tab | null;
  const [tab, setTab] = useState<Tab>(requested && TABS.includes(requested) ? requested : "overview");

  const { data: unit, isLoading } = useQuery<Equipment>({ queryKey: ["/api/equipment", id] });
  const summary = useEquipmentQuery<UnitSummary>(`/api/equipment/${id}/summary`, !!id);
  const settings = useShopQuery<Settings>("/settings");
  const board = useShopQuery<ShopBoard>("/board");
  const start = useStartService();
  const { data: users } = useQuery<User[]>({ queryKey: ["/api/users"] });
  const files = useQuery<EquipmentFile[]>({ queryKey: ["/api/equipment", id, "files"], enabled: !!id });
  const linked = useQuery<Linked[]>({ queryKey: ["/api/equipment", id, "linked-tickets"], enabled: !!id });

  useEffect(() => {
    if (!unit?.name) return;
    document.title = `${unit.name} | High Plains Property Maintenance`;
    return () => { document.title = "High Plains Property Maintenance"; };
  }, [unit?.name]);

  const write = useEquipmentWrite(() => setEditing(null));
  const restore = useEquipmentWrite();
  const remove = useEquipmentWrite(() => navigate(SHOP_PATHS.list));
  const fileWrite = useEquipmentWrite(() => setFileToDelete(null));
  const failed = (error: Error) => toast({ title: t("equipment.uploadFailed"), description: error.message, variant: "destructive" });

  const photo = useMutation({
    mutationFn: async (file: File) => {
      const signed = await apiRequest("POST", `/api/equipment/${id}/profile-photo-upload-url`, undefined, companyHeaders(companyId));
      const { uploadUrl, storagePath } = await signed.json();
      const put = await fetch(uploadUrl, { method: "PUT", body: file, headers: { "Content-Type": file.type } });
      if (!put.ok) throw new Error(t("equipment.uploadFailed"));
      await write.mutateAsync(patchUnit(id!, { profilePhotoPath: storagePath }));
    },
    onError: failed,
  });
  const upload = useMutation({
    mutationFn: async (file: File) => uploadEquipmentFile(companyId, id!, file, { documentKind: fileKind }),
    onSuccess: () => { void files.refetch(); toast({ title: t("equipment.fileUploaded") }); },
    onError: failed,
  });

  if (isLoading) return <Skeleton className="h-64 w-full" />;
  if (!unit) {
    return (
      <div className="py-12 text-center">
        <p className="text-muted-foreground">{t("equipment.equipmentNotFound")}</p>
        <Button asChild variant="outline" className="mt-4"><Link href={SHOP_PATHS.list}>{t("equipment.backToEquipment")}</Link></Button>
      </div>
    );
  }

  const retired = unit.status === "retired";
  const plated = isPlated(unit);
  const info = summary.data;
  const description = equipmentDescription(unit);
  const vehicle = [unit.year, unit.make, unit.model].filter(Boolean).join(" ");
  const registration = equipmentDateInput(unit.registrationExpiration) || null;
  const assigned = users?.find(u => u.id === unit.assignedToId)?.name;
  const openService = [...(board.data?.next ?? []), ...(board.data?.inShop ?? []), ...(board.data?.waitingParts ?? [])]
    .find(job => job.kind === "service" && job.equipmentId === unit.id);
  const notSet = <Muted>{t("eqo.notSet")}</Muted>;
  const or = (value: React.ReactNode) => (value === null || value === undefined || value === "" ? notSet : value);
  const date = (value: unknown) => {
    const text = equipmentDateInput(value as string | Date | null);
    return text ? day(text) : null;
  };

  const editButton = (card: Card, allowed = true) => allowed && (
    <Button size="sm" variant="outline" onClick={() => setEditing(card)} data-testid={`button-edit-${card}`}>{t("common.edit")}</Button>
  );

  // ── Dialog fields, one set per card ─────────────────────────────────────
  const field = (key: string, label: string, kind?: FieldDef["kind"], extra?: Partial<FieldDef>): FieldDef =>
    ({ key, label, kind, ...extra });
  const opinionOptions = [{ value: "", label: t("eqo.opinion.none") },
    ...SHOP_OPINIONS.map(value => ({ value, label: t(`eqo.opinion.${value}`) }))];
  const forms: Record<Card, { fields: FieldDef[]; title: string }> = {
    unit: {
      title: t("eqo.editTitle", { name: unit.name }),
      fields: [
        field("name", t("equipment.nameTruckId"), undefined, { required: true, help: t("equipment.nameTruckIdHelp") }),
        field("equipmentType", t("common.type"), "select",
          { options: SERVICE_EQUIPMENT_TYPES.map(value => ({ value, label: t(`equipment.types.${value}`) })) }),
        // Retiring and bringing back are their own actions.
        ...(retired ? [] : [field("status", t("common.status"), "select",
          { options: ["active", "in_repair", "out_of_service"].map(value => ({ value, label: t(`equipment.statusLabels.${value}`) })) })]),
        field("snowRole", t("equipment.snowRole"), "select", { help: t("equipment.snowRoleHelp"),
          options: [{ value: "", label: t("equipment.notUsedForSnow") }, ...SNOW_ROLES.map(value => ({ value, label: t(`snow.roles.${value}`) }))] }),
        field("assignedToId", t("ticketDetail.assignedTo"), "select",
          { options: [{ value: "", label: t("common.unassigned") }, ...(users ?? []).map(u => ({ value: u.id, label: u.name }))] }),
        field("location", t("ticketDetail.location")),
        field("make", t("equipment.make")),
        field("model", t("equipment.model")),
        field("year", t("equipment.year"), "number"),
        field("fuelType", t("equipment.fuelType"), "select", { options: [{ value: "", label: t("equipment.fuelTypes.not_specified") },
          ...["gasoline", "diesel", "propane", "electric", "hybrid"].map(value => ({ value, label: t(`equipment.fuelTypes.${value}`) }))] }),
        field("warrantyExpiration", t("equipment.warrantyExpiration"), "date"),
        ...(unit.equipmentType === "mower" || unit.deckSize ? [field("deckSize", t("equipment.deckSize"))] : []),
        ...(unit.equipmentType === "trailer" || unit.axleCount || unit.loadRating || unit.tireSize ? [
          field("axleCount", t("equipment.axleCount"), "number"), field("loadRating", t("equipment.loadRating")),
          field("tireSize", t("equipment.tireSize")),
        ] : []),
        ...(unit.equipmentType === "specialty" || unit.customSpecs ? [field("customSpecs", t("eqo.details.specs"), "specs")] : []),
        field("notes", t("common.notes"), "textarea"),
      ],
    },
    registration: { title: t("eqo.paper.registration"), fields: [
      field("licensePlate", t("equipment.licensePlate")), field("registrationExpiration", t("equipment.registrationExpiration"), "date"),
      field("registrationState", t("eqo.paper.state")),
    ] },
    toll: { title: t("eqo.toll.name"), fields: [
      field("tollOnAccount", t("eqo.paper.onAccount"), "check"), field("tollTransponder", t("eqo.paper.transponder")),
    ] },
    purchase: { title: t("eqo.paper.purchase"), fields: [
      field("purchaseDate", t("equipment.purchaseDate"), "date"), field("purchasedFrom", t("eqo.paper.from")),
      field("purchasePriceCents", t("eqo.paper.price"), "money"), field("currentValueCents", t("eqo.paper.valueToday"), "money"),
      field("lienHolder", t("eqo.paper.lien")),
    ] },
    identification: { title: t("eqo.paper.identification"), fields: [
      field("serialNumber", t("equipment.serialNumber")), field("year", t("equipment.year"), "number"),
      field("make", t("equipment.make")), field("model", t("equipment.model")),
      field("gvwrLbs", t("eqo.paper.gvwrLbs"), "number"),
      ...(office ? [field("titleHolder", t("eqo.paper.title"))] : []),
    ] },
    fuel: { title: t("eqo.paper.fuelCard"), fields: [
      field("fuelCard", t("eqo.paper.cardLabel"), undefined, { help: t("eqo.paper.fuelCardHelp") }),
    ] },
    opinion: { title: t("eqo.opinion.title"), fields: [field("shopOpinion", t("eqo.opinion.title"), "select", { options: opinionOptions })] },
  };
  const initial = { ...unit, registrationExpiration: registration,
    purchaseDate: equipmentDateInput(unit.purchaseDate), warrantyExpiration: equipmentDateInput(unit.warrantyExpiration) };

  const suggestion = info?.suggestion;
  const details: [string, React.ReactNode][] = ([
    [t("equipment.fuelType"), unit.fuelType && unit.fuelType !== "not_specified" ? t(`equipment.fuelTypes.${unit.fuelType}`) : null],
    [t("equipment.warrantyExpiration"), date(unit.warrantyExpiration)],
    [t("equipment.deckSize"), unit.deckSize],
    [t("equipment.axleCount"), unit.axleCount],
    [t("equipment.loadRating"), unit.loadRating],
    [t("equipment.tireSize"), unit.tireSize],
    ...Object.entries((unit.customSpecs ?? {}) as Record<string, string>),
    [t("common.notes"), unit.notes && <span className="whitespace-pre-wrap">{unit.notes}</span>],
  ] as [string, React.ReactNode][]).filter(([, value]) => value !== null && value !== undefined && value !== "");
  const PhotoIcon = typeIcon(unit.equipmentType);

  return (
    <div className="space-y-4" data-testid="equipment-detail-page">
      <Button asChild variant="ghost" size="sm" data-testid="button-back">
        <Link href={SHOP_PATHS.list}><ArrowLeft className="mr-2 h-4 w-4" />{t("shop.rail.list")}</Link>
      </Button>
      <PageHeader
        title={<span className="inline-flex flex-wrap items-center gap-3">
          <span data-testid="text-equipment-name">{unit.name}</span><UnitStatusBadge status={unit.status} />
        </span>}
        subtitle={description || t(`equipment.types.${unit.equipmentType}`)}
        actions={<>
          {!retired && <Button variant="outline" onClick={() => setLogging(true)} data-testid="button-log-problem">{t("shop.problem.title")}</Button>}
          {office && !retired && <Button variant="outline" onClick={() => setRetiring(true)} disabled={!info} data-testid="button-retire">{t("eqo.retire.action")}</Button>}
          {office && retired && <Button variant="outline" disabled={restore.isPending} data-testid="button-restore"
            onClick={() => restore.mutate({ method: "POST", url: `/api/equipment/${unit.id}/restore` })}>{t("eqo.retire.restore")}</Button>}
          {admin && <Button variant="ghost" onClick={() => setDeleting(true)} data-testid="button-delete">
            <Trash2 className="mr-2 h-4 w-4" />{t("common.delete")}
          </Button>}
          <Button onClick={() => setEditing("unit")} data-testid="button-edit"><Edit2 className="mr-2 h-4 w-4" />{t("common.edit")}</Button>
        </>} />
      {retired && (
        <p className="rounded-md border p-3 text-sm" data-testid="text-retired">
          {[unit.retiredOn ? t("eqo.retire.retiredOn", { date: day(unit.retiredOn) }) : t("equipment.statusLabels.retired"),
            unit.salePriceCents != null && `${t("eqo.retire.price")}: ${money(unit.salePriceCents)}`,
            unit.retiredNote].filter(Boolean).join(" · ")}
          {unit.tollOnAccount && <span className="block">{t("eqo.retire.toll")}</span>}
        </p>
      )}

      <Tabs value={tab} onValueChange={value => setTab(value as Tab)}>
        <TabsList className="h-auto max-w-full flex-wrap justify-start">
          {TABS.map(key => <TabsTrigger key={key} value={key} data-testid={`tab-${key}`}>{t(`eqo.tabs.${key}`)}</TabsTrigger>)}
        </TabsList>

        <TabsContent value="overview" className="mt-4">
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <div className="min-w-0 space-y-4">
              {!retired && (
                <FactCard title={t("eqo.unitPage.nextService")} testId="card-next-service"
                  action={info?.nextService && <DueLabel date={info.nextService.dueDate} />}>
                  {!info ? <Skeleton className="h-10 w-full" /> : (
                    <p className="text-sm">
                      {info.nextService ? info.nextService.tasks.map(task => taskName(task.name)).join(", ") : t("eqo.unitPage.noService")}
                      {info.estimate && <span className="block text-muted-foreground">
                        {t("shop.schedule.estimated")} {num(info.estimate.value)} {meterUnit(info.meterType)}
                      </span>}
                    </p>
                  )}
                  {openService ? <Button asChild size="sm" variant="outline"><Link href={SHOP_PATHS.job(openService.id)}>{t("shop.schedule.openJob")}</Link></Button>
                    : shop && <Button size="sm" disabled={start.isPending} onClick={() => start.mutate(unit.id)}>{t("shop.startService")}</Button>}
                </FactCard>
              )}
              <UnitOpenJobs equipmentId={unit.id} />
              {(linked.data?.length ?? 0) > 0 && (
                <FactCard title={t("eqo.unitPage.todos")} testId="card-linked-tickets">
                  <ul className="space-y-2 text-sm">
                    {linked.data!.map(ticket => (
                      <li key={ticket.id} className="flex flex-wrap items-center justify-between gap-2">
                        <Link href={`/dashboard/tickets/${ticket.id}`} className="min-w-0 break-words hover:underline">{ticket.title}</Link>
                        {ticket.completedAt && <Dot tone="success">{t("shop.job.done")}</Dot>}
                      </li>
                    ))}
                  </ul>
                </FactCard>
              )}
              <UnitJobHistory equipmentId={unit.id} />
            </div>
            <div className="min-w-0 space-y-4">
              <FactCard title={t("eqo.opinion.title")} testId="card-opinion" action={editButton("opinion", shop)}>
                <p className="text-sm">{unit.shopOpinion ? t(`eqo.opinion.${unit.shopOpinion}`) : <Muted>{t("eqo.opinion.none")}</Muted>}
                  {unit.shopOpinion && info?.shopOpinionByName && <Muted> · {info.shopOpinionByName}</Muted>}</p>
              </FactCard>
              {!retired && (
                <FactCard title={t("eqo.replacement.title")} testId="card-replacement"
                  action={suggestion && <Dot testId="text-verdict" tone={suggestion.verdict === "replace" ? "danger"
                    : suggestion.verdict === "watch" ? "warning" : suggestion.verdict === "keep" ? "success" : "info"}>
                    {t(`eqo.replacement.${suggestion.verdict}`)}</Dot>}>
                  {!suggestion ? (summary.isError ? <LoadFailed /> : <Skeleton className="h-10 w-full" />) : (
                    <ul className="space-y-1 text-sm">
                      {suggestion.verdict === "new" ? <li>{t("eqo.replacement.noHistory")}</li>
                        : suggestion.reasons.length ? suggestion.reasons.map((r, i) => <li key={i}>{reason(r)}</li>)
                          : <li>{t("eqo.replacement.low")}</li>}
                      {suggestion.missing.map(key => (
                        <li key={key}><button type="button" className="text-left text-primary underline" onClick={() => setTab("paperwork")}>
                          {t(`eqo.replacement.add_${key}`)}
                        </button></li>
                      ))}
                      <li className="text-muted-foreground">{t("eqo.replacement.decision")}: {unit.replacementDecision
                        ? t(`eqo.opinion.${unit.replacementDecision}`) : t("eqo.replacement.notDecided")}</li>
                    </ul>
                  )}
                </FactCard>
              )}
              {info && (
                <FactCard title={t("eqo.unitPage.last12")} testId="card-last-12" facts={[
                  [t("eqo.unitPage.totalCost"), money(info.figures.totalCents)],
                  [t("eqo.unitPage.repairs"), money(info.figures.repairCents)],
                  [t("eqo.unitPage.daysDown"), info.figures.daysDown],
                ]} />
              )}
              <FactCard title={t("eqo.unitPage.assignment")} testId="card-assignment" facts={[
                [t("ticketDetail.assignedTo"), assigned ?? <Muted>{t("common.unassigned")}</Muted>],
                [t("ticketDetail.location"), or(unit.location)],
                [t("equipment.snowRole"), unit.snowRole ? t(`snow.roles.${unit.snowRole}`) : <Muted>{t("eqo.none")}</Muted>],
              ]} />
              {details.length > 0 && <FactCard title={t("eqo.details.title")} testId="card-details" facts={details} />}
              <FactCard title={t("equipment.profilePhoto")} testId="card-photo">
                <input ref={photoInput} type="file" accept="image/*" className="hidden" data-testid="input-photo-file"
                  onChange={e => { const file = e.target.files?.[0]; if (file) photo.mutate(file); e.target.value = ""; }} />
                {unit.profilePhotoPath
                  ? <img src={unit.profilePhotoPath} alt={unit.name} className="max-h-64 w-full rounded-md object-contain" data-testid="img-profile-photo" />
                  : <div className="flex h-32 items-center justify-center rounded-md border border-dashed"><PhotoIcon className="h-10 w-10 text-muted-foreground" /></div>}
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" disabled={photo.isPending} onClick={() => photoInput.current?.click()} data-testid="button-upload-photo">
                    {photo.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}
                    {unit.profilePhotoPath ? t("equipment.replacePhoto") : t("equipment.uploadPhoto")}
                  </Button>
                  {unit.profilePhotoPath && <Button size="sm" variant="ghost" disabled={write.isPending}
                    onClick={() => write.mutate(patchUnit(unit.id, { profilePhotoPath: null }))} data-testid="button-remove-photo">
                    {t("equipment.removePhoto")}
                  </Button>}
                </div>
              </FactCard>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="paperwork" className="mt-4">
          <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
            <FactCard title={t("eqo.paper.registration")} testId="card-registration"
              action={office && <div className="flex flex-wrap gap-2">
                {plated && !retired && <Button size="sm" variant="outline" onClick={() => setRenewing(true)} data-testid="button-renew">{t("eqo.renewals.markRenewed")}</Button>}
                {editButton("registration")}
              </div>}
              facts={[
                [t("eqo.paper.plate"), or(unit.licensePlate)],
                [t("eqo.renewals.expires"), plated && !retired ? <Expiry date={registration} testId="text-registration-expiry" /> : or(registration && day(registration))],
                [t("eqo.paper.state"), or(unit.registrationState)],
              ]} />
            <FactCard title={t("eqo.paper.insurance")} testId="card-insurance"
              facts={plated && !retired ? [
                [t("eqo.paper.coveredBy"), t("eqo.policy.name")],
                [t("eqo.policy.carrier"), or(settings.data?.autoPolicyCarrier)],
                [t("eqo.policy.number"), or(settings.data?.autoPolicyNumber)],
                [t("eqo.renewals.expires"), <Expiry date={settings.data?.policyDocument?.expiresOn ?? null}
                  empty={t(settings.data?.policyDocument ? "eqo.policy.noDate" : "eqo.policy.notLinked")} testId="text-insurance-expiry" />],
              ] : undefined}>
              {!(plated && !retired) && <p className="text-sm text-muted-foreground">{t("eqo.notNeeded")}</p>}
            </FactCard>
            <FactCard title={t("eqo.toll.name")} testId="card-toll" action={editButton("toll", office)} facts={[
              [t("eqo.paper.onAccount"), unit.tollOnAccount ? <Dot tone="success">{t("eqo.yes")}</Dot>
                : plated && !retired ? <Dot tone="warning">{t("eqo.no")}</Dot> : <Muted>{t("eqo.no")}</Muted>],
              [t("eqo.paper.transponder"), unit.tollTransponder
                ?? <Muted>{t(unit.equipmentType === "trailer" ? "eqo.toll.plateOnly" : "eqo.none")}</Muted>],
            ]}>
              {office && (unit.tollOnAccount || (plated && !retired)) && <TollButton unit={unit} onAccount={unit.tollOnAccount} />}
            </FactCard>
            <FactCard title={t("eqo.paper.purchase")} testId="card-purchase" action={editButton("purchase", office)} facts={[
              [t("eqo.paper.bought"), or(date(unit.purchaseDate))],
              [t("eqo.paper.from"), or(unit.purchasedFrom)],
              [t("eqo.paper.price"), or(unit.purchasePriceCents != null ? money(unit.purchasePriceCents) : null)],
              [t("eqo.paper.valueToday"), unit.currentValueCents != null ? <>{money(unit.currentValueCents)}
                {unit.currentValueAsOf && <Muted> · {t("eqo.paper.asOf", { date: day(unit.currentValueAsOf) })}</Muted>}</> : notSet],
              [t("eqo.paper.lien"), unit.lienHolder ?? <Muted>{t("eqo.none")}</Muted>],
            ]} />
            <FactCard title={t("eqo.paper.identification")} testId="card-identification" action={editButton("identification")} facts={[
              [t("equipment.serialNumber"), or(unit.serialNumber)],
              [t("eqo.paper.ymm"), or(vehicle)],
              [t("eqo.paper.gvwr"), or(unit.gvwrLbs ? `${num(unit.gvwrLbs)} lb` : null)],
              [t("eqo.paper.title"), or(unit.titleHolder)],
            ]} />
            <FactCard title={t("eqo.paper.fuelCard")} testId="card-fuel" action={editButton("fuel")} facts={[
              [t("eqo.paper.cardLabel"), or(unit.fuelCard)],
              [t("ticketDetail.assignedTo"), assigned ?? <Muted>{t("common.unassigned")}</Muted>],
            ]} />
          </div>
        </TabsContent>

        <TabsContent value="service" className="mt-4 space-y-4">
          {retired ? <p className="text-sm text-muted-foreground">{t("eqo.unitPage.offSchedule")}</p>
            : !info ? (summary.isError ? <LoadFailed /> : <Skeleton className="h-40 w-full" />) : (
              <Rows template="1.6fr 1.2fr 1.2fr 1fr auto" empty={t("shop.plans.noTasks")}
                columns={[t("shop.kinds.service"), t("shop.plans.every"), t("shop.schedule.lastDone"), t("eqo.unitPage.nextDue"), ""]}
                rows={info.tasks.map(task => ({
                  key: task.id, testId: `row-task-${task.id}`,
                  cells: [
                    <span className="font-semibold">{taskName(task.name)}</span>,
                    [task.everyMeter && `${num(task.everyMeter)} ${meterUnit(info.meterType) || t("shop.plans.meterUnits")}`,
                      task.everyMonths && t("shop.plans.months", { count: task.everyMonths })].filter(Boolean).join(` ${t("shop.plans.or")} `),
                    task.lastDone ? `${day(task.lastDone.doneOn)}${task.lastDone.meterValue != null
                      ? ` · ${num(task.lastDone.meterValue)} ${meterUnit(info.meterType)}` : ""}` : notSet,
                    task.due.dueDate ? <DueLabel date={task.due.dueDate} /> : <Muted>{t("shop.schedule.needsStart")}</Muted>,
                    <Button size="sm" variant="outline" onClick={() => setBaseline(task)} data-testid={`button-baseline-${task.id}`}>
                      {t("shop.schedule.setStart")}
                    </Button>,
                  ],
                }))} />
            )}
          <UnitJobHistory equipmentId={unit.id} />
        </TabsContent>

        <TabsContent value="files" className="mt-4 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Select value={fileKind} onValueChange={value => setFileKind(value as EquipmentDocumentKind)}>
              <SelectTrigger className="w-48" aria-label={t("common.type")} data-testid="select-file-kind"><SelectValue /></SelectTrigger>
              <SelectContent>
                {EQUIPMENT_DOCUMENT_KINDS.filter(kind => office || (kind !== "registration" && kind !== "title"))
                  .map(kind => <SelectItem key={kind} value={kind}>{t(`shop.fileKinds.${kind}`)}</SelectItem>)}
              </SelectContent>
            </Select>
            <input ref={fileInput} type="file" accept={EQUIPMENT_FILE_ACCEPT} className="hidden" data-testid="input-file-upload"
              onChange={e => { const file = e.target.files?.[0]; if (file) upload.mutate(file); e.target.value = ""; }} />
            <Button disabled={upload.isPending} onClick={() => fileInput.current?.click()} data-testid="button-upload-file">
              {upload.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}
              {t("common.upload")}
            </Button>
          </div>
          {files.isError ? <LoadFailed /> : !files.data ? <Skeleton className="h-24 w-full" /> : (
            <Rows template="2fr 1fr auto" empty={t("equipment.noFilesUploaded")}
              columns={[t("common.name"), t("common.type"), ""]}
              rows={files.data.map(file => ({
                key: file.id, testId: `row-file-${file.id}`,
                cells: [
                  <a href={file.storagePath} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 break-all font-medium hover:underline">
                    {file.fileType === "image" ? <ImageIcon className="h-4 w-4 shrink-0" /> : <FileText className="h-4 w-4 shrink-0" />}{file.fileName}
                  </a>,
                  file.documentKind ? t(`shop.fileKinds.${file.documentKind}`) : notSet,
                  // The server keeps job photos and title papers from roles that may not remove them.
                  (office && !shop && file.jobId && file.documentKind !== "invoice")
                    || (!office && (file.documentKind === "registration" || file.documentKind === "title")) ? null
                    : <Button size="icon" variant="ghost" aria-label={t("equipment.deleteFile")} onClick={() => setFileToDelete(file)}
                      data-testid={`button-delete-file-${file.id}`}><Trash2 className="h-4 w-4 text-destructive" /></Button>,
                ],
              }))} />
          )}
        </TabsContent>
      </Tabs>

      <LogProblemDialog open={logging} onOpenChange={setLogging} equipmentId={unit.id} />
      {editing && <FieldDialog key={editing} {...forms[editing]} initial={initial} saving={write.isPending}
        onClose={() => setEditing(null)} onSave={changes => write.mutate(patchUnit(unit.id, changes))} />}
      {renewing && <RenewDialog unit={unit} expiresOn={registration} onClose={() => setRenewing(false)} />}
      {retiring && info && <RetireDialog unit={unit} snowTeams={info.snowTeams} onClose={() => setRetiring(false)} />}
      <Dialog open={!!baseline} onOpenChange={open => { if (!open) setBaseline(null); }}>
        <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto">
          <DialogHeader><DialogTitle>{t("shop.schedule.lastDone")}: {baseline && taskName(baseline.name)}</DialogTitle></DialogHeader>
          {baseline && info && <BaselineForm close={() => setBaseline(null)} unit={{
            id: unit.id, meterType: info.meterType, estimate: info.estimate,
            needsStart: [{ taskId: baseline.id, name: baseline.name }],
          }} />}
        </DialogContent>
      </Dialog>
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("equipment.deleteEquipment")}</AlertDialogTitle>
            <AlertDialogDescription>{t("eqo.remove.confirm", { name: unit.name })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" data-testid="button-confirm-delete"
              onClick={() => remove.mutate({ method: "DELETE", url: `/api/equipment/${unit.id}` })}>{t("common.delete")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={!!fileToDelete} onOpenChange={open => { if (!open) setFileToDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("equipment.deleteFile")}</AlertDialogTitle>
            <AlertDialogDescription className="break-all">{fileToDelete?.fileName}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => fileWrite.mutate({ method: "DELETE", url: `/api/equipment/${unit.id}/files/${fileToDelete!.id}` })}>
              {t("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
