import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import { useTranslation } from "react-i18next";
import { Camera, FileText, Loader2, MapPin, Upload, UserPlus, X } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useSetBreadcrumbs } from "@/hooks/use-breadcrumbs";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { extractApiErrorMessage, taskValidationMessage } from "@/lib/apiError";
import { qboJson } from "@/lib/qboReview";
import { scopeOf } from "@/lib/estimateSettings";
import { FLOW_STEP, PROJECTS_API, PROJECT_COUNTS_API, PROJECTS_PATH } from "@/lib/projectCenter";
import { projectCenterRequestHref, validateProjectCenterReturnUrl } from "@/lib/ticketListReturn";
import { accessRole } from "../../../../lib/db/src/accessRole";
import { isCustomerSelectableForNewWork } from "../../../../lib/db/src/customerSelectability";
import { WORK_TYPE_CATALOG } from "@shared/workTypeCatalog";
import { findSeededTicketType } from "@shared/ticketVisuals";
import type { CompanyUser, Customer, TicketType, User } from "@shared/schema";
import { SectionRailLayout } from "@/components/nav/SectionRail";
import { ProjectCenterRail } from "@/components/nav/projectCenterRail";
import { StepBand, StepTracker } from "@/components/nav/StepBand";
import CustomerSearchInput from "@/components/CustomerSearchInput";
import { DatePickerField } from "@/components/DatePickerField";
import { prospectQuickAddBody } from "@/components/customerWizard/wizardModel";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface CompanyUserWithDetails {
  companyUser: CompanyUser;
  user: User;
  isSuperAdmin: boolean;
}

interface SelectedCustomerSummary {
  id: string;
  name: string;
  street?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
}

function formatPropertyAddress(c: SelectedCustomerSummary | null): string {
  if (!c) return "";
  return [c.street, [c.city, c.state, c.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
}

export default function NewEstimateRequestPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const search = useSearch();
  const params = new URLSearchParams(search);
  const returnUrl = validateProjectCenterReturnUrl(params.get("return"));
  const initialAssigneeId = params.get("assigneeId");
  const initialAssigneeName = params.get("assigneeName");
  const initialCustomerId = params.get("customerId");

  const companyId = user?.activeCompanyId ?? "";
  const requestScope = scopeOf(user);
  const backHref = returnUrl ?? FLOW_STEP.requests.href;

  const [customer, setCustomer] = useState<SelectedCustomerSummary | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [locationLabel, setLocationLabel] = useState("");
  const [locationDescription, setLocationDescription] = useState("");
  const [assignedToId, setAssignedToId] = useState<string>(initialAssigneeId ?? "");
  const [priority, setPriority] = useState<"low" | "normal" | "high" | "urgent">("normal");
  const [scheduleBy, setScheduleBy] = useState("");
  const [dueDate, setDueDate] = useState<Date | undefined>(undefined);
  const [photos, setPhotos] = useState<{ path: string; previewUrl: string }[]>([]);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  const [documents, setDocuments] = useState<{ path: string; fileName: string }[]>([]);
  const [isUploadingDocument, setIsUploadingDocument] = useState(false);
  const [errors, setErrors] = useState<{ customer?: string; title?: string; assignedTo?: string }>({});
  const documentCompanyId = useRef<string | null>(null);
  const appliedAssigneeName = useRef(false);

  // Quick-add prospect state
  const [showProspectDialog, setShowProspectDialog] = useState(false);
  const [prospectName, setProspectName] = useState("");
  const [prospectContactName, setProspectContactName] = useState("");
  const [prospectContactEmail, setProspectContactEmail] = useState("");
  const [prospectContactPhone, setProspectContactPhone] = useState("");
  const [prospectAddr, setProspectAddr] = useState({ street: "", city: "", state: "", zip: "" });

  useSetBreadcrumbs([
    { label: t("projectCenter.title"), href: PROJECTS_PATH },
    { label: t("projectCenter.steps.requests"), href: backHref },
    { label: t("projectCenter.newRequest.breadcrumb") },
  ], [backHref, t]);

  const { data: ticketTypes = [] } = useQuery<TicketType[]>({
    queryKey: ["/api/ticket-types"],
  });

  const { data: companyUsersData = [] } = useQuery<CompanyUserWithDetails[]>({
    queryKey: ["/api/companies/users"],
  });

  const prefillCustomer = useQuery<Customer>({
    queryKey: ["/api/customers", initialCustomerId, companyId],
    enabled: !!initialCustomerId && !!companyId && !customer,
    queryFn: async () => (await apiRequest("GET", `/api/customers/${encodeURIComponent(initialCustomerId!)}`)).json(),
  });

  useEffect(() => {
    const c = prefillCustomer.data;
    if (!c || customer) return;
    if (isCustomerSelectableForNewWork(c)) {
      setCustomer({ id: c.id, name: c.name, street: c.street, city: c.city, state: c.state, zip: c.zip });
    }
  }, [prefillCustomer.data, customer]);

  const teamMembers = useMemo(() => {
    return companyUsersData
      .filter(item =>
        accessRole(item.companyUser.role) === "admin" ||
        item.companyUser.role === "office" ||
        item.companyUser.role === "field_manager" ||
        item.companyUser.role === "chemical_manager" ||
        item.companyUser.role === "irrigation_manager" ||
        item.companyUser.role === "shop_manager",
      )
      .map(item => ({
        id: item.companyUser.userId,
        name: item.user?.name || item.user?.email || item.companyUser.userId,
        role: item.companyUser.role,
      }));
  }, [companyUsersData]);

  // Pre-fill assignee from manager name filter when navigated from Project Center filtered by manager
  useEffect(() => {
    if (appliedAssigneeName.current || assignedToId || !initialAssigneeName || teamMembers.length === 0) return;
    const match = teamMembers.find(m => m.name.toLowerCase() === initialAssigneeName.trim().toLowerCase());
    if (match) {
      appliedAssigneeName.current = true;
      setAssignedToId(match.id);
    }
  }, [assignedToId, initialAssigneeName, teamMembers]);

  const initProjectMutation = useMutation({
    mutationFn: async () => apiRequest("POST", "/api/ticket-types/init-project", {}),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["/api/ticket-types"] });
    },
  });

  const createProspectMutation = useMutation({
    mutationFn: async () => qboJson<{ customer: Customer }>(
      "POST",
      "/api/customers/wizard",
      companyId,
      prospectQuickAddBody(prospectName, prospectAddr, {
        name: prospectContactName,
        email: prospectContactEmail,
        phone: prospectContactPhone,
      }),
    ),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({
        predicate: q => typeof q.queryKey[0] === "string" &&
          (q.queryKey[0] === "/api/customers" || q.queryKey[0].startsWith("/api/customers?")),
      });
      setCustomer({
        id: res.customer.id,
        name: res.customer.name,
        street: res.customer.street,
        city: res.customer.city,
        state: res.customer.state,
        zip: res.customer.zip,
      });
      setShowProspectDialog(false);
      setProspectName("");
      setProspectContactName("");
      setProspectContactEmail("");
      setProspectContactPhone("");
      setProspectAddr({ street: "", city: "", state: "", zip: "" });
      setErrors(prev => ({ ...prev, customer: undefined }));
      toast({ title: t("newTicket.prospectCreated") });
    },
    onError: () => {
      toast({ title: t("customerWizard.quickAddFailed"), description: t("customerWizard.result.failed"), variant: "destructive" });
    },
  });

  const handlePhotoUpload = useCallback(async (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = "";
    if (!files.length) return;
    setIsUploadingPhoto(true);
    try {
      for (const file of files) {
        if (!file.type.startsWith("image/") || file.size > 10 * 1024 * 1024) continue;
        const urlRes = await apiRequest("POST", "/api/tickets/photo-upload-url");
        const { uploadURL, objectPath } = await urlRes.json();
        const putRes = await fetch(uploadURL, { method: "PUT", body: file, headers: { "Content-Type": file.type } });
        if (!putRes.ok) throw new Error("Failed to upload photo");
        const previewUrl = URL.createObjectURL(file);
        setPhotos(prev => [...prev, { path: objectPath, previewUrl }]);
      }
      toast({ title: t("newTicket.photoAdded") });
    } catch {
      toast({ title: t("newTicket.createFailed"), variant: "destructive" });
    } finally {
      setIsUploadingPhoto(false);
    }
  }, [t, toast]);

  const handleDocumentUpload = useCallback(async (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = "";
    if (!files.length) return;
    setIsUploadingDocument(true);
    try {
      for (const file of files) {
        if (file.type !== "application/pdf" || file.size > 20 * 1024 * 1024) {
          toast({ title: t("newTicket.pdfOnly"), variant: "destructive" });
          continue;
        }
        if (!companyId || (documentCompanyId.current && documentCompanyId.current !== companyId)) {
          throw new Error(t("companyDocuments.errors.companyChanged"));
        }
        const urlRes = await apiRequest("POST", "/api/tickets/document-upload-url", undefined, {
          headers: { "X-Company-Id": companyId },
        });
        const { uploadURL, objectPath } = await urlRes.json();
        const putRes = await fetch(uploadURL, { method: "PUT", body: file, headers: { "Content-Type": file.type } });
        if (!putRes.ok) throw new Error("Failed to upload document");
        documentCompanyId.current = companyId;
        setDocuments(prev => [...prev, { path: objectPath, fileName: file.name }]);
      }
    } catch (err) {
      toast({ title: t("newTicket.createFailed"), description: err instanceof Error ? err.message : undefined, variant: "destructive" });
    } finally {
      setIsUploadingDocument(false);
    }
  }, [companyId, t, toast]);

  const createRequestMutation = useMutation({
    mutationFn: async () => {
      let activeTypes = ticketTypes.filter(tt => tt.isActive === "true");
      let estType = findSeededTicketType(activeTypes, "estimate_request");
      if (!estType) {
        await initProjectMutation.mutateAsync();
        const refreshed = await (await apiRequest("GET", "/api/ticket-types")).json() as TicketType[];
        activeTypes = refreshed.filter(tt => tt.isActive === "true");
        estType = findSeededTicketType(activeTypes, "estimate_request");
      }
      if (!estType) throw new Error("Estimate Request ticket type is not configured");

      return apiRequest("POST", "/api/tickets", {
        ticketTypeId: estType.id,
        customerId: customer!.id,
        workType: "estimate_request",
        billingBehavior: WORK_TYPE_CATALOG.estimate_request.billingBehavior,
        title: title.trim(),
        description: description.trim() || null,
        priority,
        assignedToId,
        scheduleBy: scheduleBy || null,
        dueDate: dueDate ? new Date(dueDate.getFullYear(), dueDate.getMonth(), dueDate.getDate(), 12, 0, 0) : null,
        locationLabel: locationLabel.trim() || null,
        locationDescription: locationDescription.trim() || null,
        photos: photos.length > 0 ? photos.map(p => p.path) : null,
        documents: documents.length > 0 ? documents.map(d => d.path) : null,
        documentNames: documents.length > 0 ? documents.map(d => d.fileName) : null,
      }, documents.length > 0 && documentCompanyId.current
        ? { headers: { "X-Company-Id": documentCompanyId.current } }
        : undefined);
    },
    onSuccess: async (res) => {
      const created = await res.json() as { id: string };
      void queryClient.invalidateQueries({ queryKey: ["/api/tickets"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/estimates/board"] });
      void queryClient.invalidateQueries({ queryKey: [PROJECTS_API] });
      void queryClient.invalidateQueries({ queryKey: [PROJECT_COUNTS_API] });
      toast({ title: t("projectCenter.newRequest.created") });
      navigate(projectCenterRequestHref(created.id, backHref));
    },
    onError: (error: Error) => {
      toast({
        title: t("newTicket.createFailed"),
        description: taskValidationMessage(error) ?? extractApiErrorMessage(error) ?? error.message,
        variant: "destructive",
      });
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const nextErrors: typeof errors = {};
    if (!customer) nextErrors.customer = t("projectCenter.newRequest.errCustomer");
    if (!title.trim()) nextErrors.title = t("projectCenter.newRequest.errTitle");
    if (!assignedToId) nextErrors.assignedTo = t("projectCenter.newRequest.errAssignee");
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    createRequestMutation.mutate();
  }

  const propertyAddress = formatPropertyAddress(customer);

  const crumb = (
    <>
      <Link href={PROJECTS_PATH} data-testid="link-crumb-project-center">{t("projectCenter.title")}</Link>
      {" › "}
      <Link href={backHref} data-testid="link-crumb-requests">{t("projectCenter.steps.requests")}</Link>
      {" › "}
      {t("projectCenter.newRequest.breadcrumb")}
    </>
  );

  return (
    <SectionRailLayout rail={<ProjectCenterRail activeKey="requests" />}>
      <div className="mx-auto max-w-3xl pb-12" data-testid="page-new-estimate-request">
        <StepBand
          step="requests"
          crumb={crumb}
          title={t("projectCenter.newRequest.title")}
          description={t("projectCenter.newRequest.description")}
          extraEyebrow={t("projectCenter.newRequest.breadcrumb")}
          trailing={<StepTracker step="requests" />}
        />

        <Card>
          <CardContent className="pt-6">
            <form onSubmit={handleSubmit} noValidate className="space-y-5">
              {/* Customer */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Label>{t("common.customer")} <span className="text-destructive">*</span></Label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={() => setShowProspectDialog(true)}
                    data-testid="button-add-prospect"
                  >
                    <UserPlus className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                    {t("newTicket.newProspect")}
                  </Button>
                </div>
                <CustomerSearchInput
                  mode="operational"
                  selectedId={customer?.id}
                  selectedCustomerName={customer?.name ?? ""}
                  expectedCompanyId={companyId}
                  requestScope={requestScope}
                  placeholder={t("projectCenter.newRequest.customerPlaceholder")}
                  testId="input-request-customer"
                  onSelect={(c) => {
                    if (!c.id) {
                      setCustomer(null);
                      return;
                    }
                    setCustomer({
                      id: c.id,
                      name: c.name,
                      street: c.street,
                      city: c.city,
                      state: c.state,
                      zip: c.zip,
                    });
                    setErrors(prev => ({ ...prev, customer: undefined }));
                  }}
                />
                {errors.customer && (
                  <p className="text-xs font-medium text-destructive" data-testid="error-request-customer">{errors.customer}</p>
                )}
              </div>

              {/* Title */}
              <div className="space-y-2">
                <Label htmlFor="req-title">{t("newTicket.titleLabel")} <span className="text-destructive">*</span></Label>
                <Input
                  id="req-title"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    if (e.target.value.trim()) setErrors(prev => ({ ...prev, title: undefined }));
                  }}
                  placeholder={t("newTicket.titlePlaceholder")}
                  aria-invalid={!!errors.title}
                  data-testid="input-request-title"
                />
                {errors.title && (
                  <p className="text-xs font-medium text-destructive" data-testid="error-request-title">{errors.title}</p>
                )}
              </div>

              {/* Description */}
              <div className="space-y-2">
                <Label htmlFor="req-description">{t("common.description")}</Label>
                <Textarea
                  id="req-description"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t("newTicket.descriptionPlaceholder")}
                  rows={3}
                  data-testid="input-request-description"
                />
              </div>

              {/* Work location (defaults to customer's property address per work-location ownership rules) */}
              <div className="space-y-2 rounded-lg border bg-muted/20 p-3.5">
                <div className="flex items-center gap-1.5 text-sm font-medium">
                  <MapPin className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                  <span>{t("workLocation.title")}</span>
                </div>
                {propertyAddress && (
                  <p className="text-xs text-muted-foreground" data-testid="text-default-property-address">
                    {t("projectCenter.newRequest.defaultLocation", { address: propertyAddress })}
                  </p>
                )}
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="req-location-label" className="text-xs">{t("workLocation.labelField")}</Label>
                    <Input
                      id="req-location-label"
                      value={locationLabel}
                      onChange={(e) => setLocationLabel(e.target.value)}
                      placeholder={propertyAddress || t("projectCenter.newRequest.locationPlaceholder")}
                      data-testid="input-work-location-label"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="req-location-desc" className="text-xs">{t("workLocation.detailsField")}</Label>
                    <Input
                      id="req-location-desc"
                      value={locationDescription}
                      onChange={(e) => setLocationDescription(e.target.value)}
                      placeholder={t("projectCenter.newRequest.locationDetailsPlaceholder")}
                      data-testid="input-work-location-description"
                    />
                  </div>
                </div>
              </div>

              {/* Assignee & Priority */}
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="req-assignee">{t("newTicket.assignedTo")} <span className="text-destructive">*</span></Label>
                  <Select
                    value={assignedToId}
                    onValueChange={(v) => {
                      setAssignedToId(v);
                      setErrors(prev => ({ ...prev, assignedTo: undefined }));
                    }}
                  >
                    <SelectTrigger id="req-assignee" data-testid="select-request-assignee">
                      <SelectValue placeholder={t("projectCenter.newRequest.assigneePlaceholder")} />
                    </SelectTrigger>
                    <SelectContent>
                      {teamMembers.map((m) => (
                        <SelectItem key={m.id} value={m.id} data-testid={`option-assignee-${m.id}`}>
                          {m.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {errors.assignedTo && (
                    <p className="text-xs font-medium text-destructive" data-testid="error-request-assignee">{errors.assignedTo}</p>
                  )}
                </div>

                <div className="space-y-2">
                  <Label htmlFor="req-priority">{t("common.priority")}</Label>
                  <Select value={priority} onValueChange={(v) => setPriority(v as typeof priority)}>
                    <SelectTrigger id="req-priority" data-testid="select-request-priority">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="low">{t("priorities.low")}</SelectItem>
                      <SelectItem value="normal">{t("priorities.normal")}</SelectItem>
                      <SelectItem value="high">{t("priorities.high")}</SelectItem>
                      <SelectItem value="urgent">{t("priorities.urgent")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* Schedule-by & Due date */}
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="req-schedule-by">{t("projectCenter.newRequest.scheduleBy")}</Label>
                  <Input
                    id="req-schedule-by"
                    type="date"
                    value={scheduleBy}
                    onChange={(e) => setScheduleBy(e.target.value)}
                    data-testid="input-request-schedule-by"
                  />
                </div>
                <div className="space-y-2">
                  <Label>{t("newTicket.dueDate")}</Label>
                  <DatePickerField
                    value={dueDate}
                    onChange={setDueDate}
                    placeholder={t("newTicket.dueDate")}
                    data-testid="input-request-due-date"
                  />
                </div>
              </div>

              {/* Photos & Documents */}
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label>{t("ticketDetail.photos")}</Label>
                  <label className="flex cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed px-3 py-3 text-sm text-muted-foreground hover:bg-muted/40">
                    {isUploadingPhoto ? <Loader2 className="h-4 w-4 animate-spin" /> : <Camera className="h-4 w-4" />}
                    <span>{t("projectCenter.newRequest.addPhotos")}</span>
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      className="sr-only"
                      onChange={handlePhotoUpload}
                      disabled={isUploadingPhoto}
                      data-testid="input-request-photos"
                    />
                  </label>
                  {photos.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {photos.map((p, idx) => (
                        <div key={p.path} className="relative h-14 w-14 overflow-hidden rounded border">
                          <img src={p.previewUrl} alt="" className="h-full w-full object-cover" />
                          <button
                            type="button"
                            className="absolute right-0.5 top-0.5 rounded-full bg-background/80 p-0.5"
                            onClick={() => setPhotos(prev => prev.filter((_, i) => i !== idx))}
                            aria-label={t("common.remove")}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <Label>{t("projectCenter.newRequest.documents")}</Label>
                  <label className="flex cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed px-3 py-3 text-sm text-muted-foreground hover:bg-muted/40">
                    {isUploadingDocument ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                    <span>{t("projectCenter.newRequest.addDocuments")}</span>
                    <input
                      type="file"
                      accept="application/pdf"
                      multiple
                      className="sr-only"
                      onChange={handleDocumentUpload}
                      disabled={isUploadingDocument}
                      data-testid="input-request-documents"
                    />
                  </label>
                  {documents.length > 0 && (
                    <ul className="space-y-1 text-xs">
                      {documents.map((doc, idx) => (
                        <li key={doc.path} className="flex items-center justify-between gap-2 rounded border px-2 py-1">
                          <span className="flex min-w-0 items-center gap-1.5 truncate">
                            <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            <span className="truncate">{doc.fileName}</span>
                          </span>
                          <button
                            type="button"
                            onClick={() => setDocuments(prev => prev.filter((_, i) => i !== idx))}
                            aria-label={t("common.remove")}
                          >
                            <X className="h-3.5 w-3.5 text-muted-foreground hover:text-foreground" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 border-t pt-4">
                <Button type="button" variant="outline" asChild data-testid="button-cancel-request">
                  <Link href={backHref}>{t("common.cancel")}</Link>
                </Button>
                <Button
                  type="submit"
                  disabled={createRequestMutation.isPending || isUploadingPhoto || isUploadingDocument}
                  data-testid="button-submit-request"
                >
                  {createRequestMutation.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                  {t("projectCenter.newRequest.submit")}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>

        <Dialog open={showProspectDialog} onOpenChange={setShowProspectDialog}>
          <DialogContent className="sm:max-w-md" data-testid="dialog-quick-prospect">
            <DialogHeader>
              <DialogTitle>{t("newTicket.newProspect")}</DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              <div className="space-y-1">
                <Label htmlFor="prospect-name">{t("customers.name")} *</Label>
                <Input id="prospect-name" value={prospectName} onChange={(e) => setProspectName(e.target.value)} data-testid="input-prospect-name" />
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <Input value={prospectContactName} onChange={(e) => setProspectContactName(e.target.value)} placeholder={t("customers.contactName")} />
                <Input value={prospectContactEmail} onChange={(e) => setProspectContactEmail(e.target.value)} placeholder={t("customers.email")} />
              </div>
              <Input value={prospectContactPhone} onChange={(e) => setProspectContactPhone(e.target.value)} placeholder={t("customers.phone")} />
              <Input value={prospectAddr.street} onChange={(e) => setProspectAddr(a => ({ ...a, street: e.target.value }))} placeholder={t("customerWizard.fields.street")} />
              <div className="grid grid-cols-3 gap-2">
                <Input value={prospectAddr.city} onChange={(e) => setProspectAddr(a => ({ ...a, city: e.target.value }))} placeholder={t("customerWizard.fields.city")} />
                <Input value={prospectAddr.state} onChange={(e) => setProspectAddr(a => ({ ...a, state: e.target.value }))} placeholder={t("customerWizard.fields.state")} />
                <Input value={prospectAddr.zip} onChange={(e) => setProspectAddr(a => ({ ...a, zip: e.target.value }))} placeholder={t("customerWizard.fields.zip")} />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setShowProspectDialog(false)}>{t("common.cancel")}</Button>
              <Button
                type="button"
                disabled={!prospectName.trim() || createProspectMutation.isPending}
                onClick={() => createProspectMutation.mutate()}
                data-testid="button-create-prospect-submit"
              >
                {createProspectMutation.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                {t("newTicket.createProspect")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </SectionRailLayout>
  );
}
