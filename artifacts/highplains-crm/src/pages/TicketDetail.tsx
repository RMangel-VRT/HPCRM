import { useState, useMemo, useEffect, useRef, useCallback } from "react";
import { useQuery, useMutation, useQueryClient, useIsMutating } from "@tanstack/react-query";
import { useRoute, Link, useLocation, useSearch } from "wouter";
import { RfpTicketProgress } from "@/components/rfps/RfpTicketProgress";
import { useRfpReturn } from "@/hooks/use-rfp-return";
import { useSetBreadcrumbs } from "@/hooks/use-breadcrumbs";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { TicketConversation, type ConversationComment } from "@/components/TicketConversation";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Checkbox } from "@/components/ui/checkbox";
import { useAuth } from "@/hooks/use-auth";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { 
  ArrowLeft,
  Send,
  Calculator,
  Check,
  ChevronRight,
  MapPin,
  User,
  CalendarDays,
  MessageSquare,
  History,
  Loader2,
  ExternalLink,
  Navigation,
  Image as ImageIcon,
  FileText,
  Receipt,
  FilePlus,
  ClipboardList,
  ClipboardCheck,
  Layers,
  Link2,
  Trash2,
  Pencil,
  UserRoundCheck,
  CornerDownLeft,
  Mail,
  RotateCw,
  Undo2,
  AlertTriangle,
  Plus,
  Clock,
  AlertCircle,
  Eye,
  Camera,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { AddTicketPhotos } from "@/components/tickets/AddTicketPhotos";
import { taskValidationMessage, extractApiErrorMessage, parseApiValidationError } from "@/lib/apiError";
import {
  consumeTicketOrigin,
  projectCenterEstimateHref,
  projectCenterJobHref,
  projectCenterOriginMeta,
  projectCenterTicketHref,
  RETURN_MARKER,
  RETURN_SCROLL_KEY,
  validateProjectCenterReturnUrl,
} from "@/lib/ticketListReturn";
import { builderPath, sendEstimate } from "@/lib/estimateBuilder";
import { fetchJson } from "@/lib/hardscapeCatalog";
import type { EstimateTicketSummaryDto } from "@shared/schema";
import { EstimateLostDialog } from "@/components/tickets/EstimateLostDialog";
import { FLOW_STEP } from "@/lib/projectCenter";
import { SectionRailLayout } from "@/components/nav/SectionRail";
import { ProjectCenterRail } from "@/components/nav/projectCenterRail";
import { DatePickerField } from "@/components/DatePickerField";
import { CrewSelect, type CrewSelectOption } from "@/components/CrewSelect";
import { TicketWorkItemsCard } from "@/components/TicketWorkItemsCard";
import type { Ticket, TicketFieldValue, TicketStatusHistory, Customer, Contact, Contract, ContractService, WorkType, TicketLink, User as UserType, CompanyUser, CustomerRateSheet, EmailLogWithDetails, ProposalWithDetails } from "@shared/schema";
import { RfpContracts } from "@/components/contracts/RfpContracts";
import { RfpLostDialog } from "@/components/tickets/RfpLostDialog";
import { RfpOnboardingChecklist } from "@/components/tickets/RfpOnboardingChecklist";
import { TicketEstimatePanel } from "@/components/estimates/TicketEstimatePanel";
import { EditQuotedPriceField, TicketInvoicingCard, TicketInvoiceGuidedCard, guidedInvoiceStep } from "@/components/invoices/TicketInvoicing";
import { ProjectBillingPanel } from "@/components/projectBilling/ProjectBillingPanel";
import { ProjectProgressCard } from "@/components/projectBilling/ProjectProgressCard";
import { ProjectStepBand } from "@/components/projectBilling/ProjectStepBand";
import {
  centsToInput,
  dollarsToCents,
  invoiceEditorPath,
  invoiceErrorMessage,
  invoiceKeys,
  moveLegacyInvoiceToCenter,
  storeInvoiceDetail,
  useCompanyGuard,
  useInvoiceCenterFeature,
} from "@/lib/invoices";
import { invalidateInvoiceSources, useInvoiceSourcePanel } from "@/lib/invoiceSources";
import { canViewBilling } from "@/lib/billing";
import { WORK_TYPE_CATALOG } from "@shared/workTypeCatalog";
import { format, formatDistanceToNow } from "date-fns";
import { MapContainer, TileLayer, Marker } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import LayerMapViewer from "@/components/LayerMapViewer";
import { typeHueVarFor, deriveStatusState, STATUS_STATE_VAR, STATUS_STATE_LABEL, findSeededTicketType, isSeededTicketType, isSeededStatus, findSeededStatus, taskWorkflowStatuses, isEstimateOwnedStatus, isLegacyEstimateRequest } from "@shared/ticketVisuals";
import { ticketHue, TaskBillingBadge } from "@/components/TicketIdentity";
import { resolveDisplayTicketType } from "@shared/ticketVisuals";
import { TicketVisitsCard } from "@/components/scheduling/TicketVisitsCard";
import { TicketPlacementActions } from "@/components/scheduling/TicketPlacementActions";
import { SkipSchedulingDialog } from "@/components/scheduling/SkipSchedulingDialog";
import { useTicketOpenVisitGuard } from "@/hooks/use-scheduling";
import { handleMultipleVisits } from "@/lib/multipleVisits";
import { focusVisitsCard, fetchTicketVisits, invalidateSchedulingEverywhere, isOpenVisit } from "@/lib/scheduling";
import { TicketSchedulingPanel, ScheduleByFact } from "@/components/TicketSchedulingPanel";
import { RecordWorkDialog, type RecordWorkMode } from "@/components/tickets/RecordWorkDialog";
import { WorkRecordedCard } from "@/components/tickets/WorkRecordedCard";
import type { TicketWorkDto } from "@shared/schema";
import { invalidateTicketScheduling, invalidateTicketStatusChange } from "@/lib/schedulingStatus";
import { dateDistanceWarningDays, formatTicketDateField, parseFlexibleCalendarDate } from "@/lib/ticketDateFields";
import { getFilteredWorkflowStatuses, TicketWorkflowStepper } from "@/components/tickets/TicketWorkflowStepper";
import { WorkLocationFields } from "@/components/workLocation/WorkLocationFields";
import { WorkLocationPin } from "@/components/workLocation/WorkLocationPin";
import { refreshWorkLocation } from "@/lib/workLocation";
import { LockedTicketField, TicketEditCustomerPicker } from "@/components/tickets/TicketEditFields";
import type { ChangeTicketType200, ChangeTicketTypeBody } from "@workspace/api-client-react";
import { TICKET_CREATION_TYPE_KEYS, TICKET_EDIT_REASONS, type TicketEditAvailability, type TicketEditReason } from "../../../../lib/db/src/ticketEditContracts";

import { AddTicketDocuments } from "@/components/tickets/AddTicketDocuments";

type TaskWork = "contract" | "extra_work";
type EditTypeChoice = { id: string; name: string; typeKey?: string | null; isActive?: string };

type TicketEditUpdate = {
  customerId?: string;
  assignedToId?: string | null;
  workType?: TaskWork;
  title?: string;
  description?: string | null;
  priority?: "low" | "normal" | "high" | "urgent";
  dueDate?: Date | null;
  workCompletedDate?: Date | null;
  invoiceCategory?: "general_maintenance" | "snow" | null;
  crewId?: string | null;
  routeOrder?: number | null;
  locationLabel?: string | null;
  locationDescription?: string | null;
  locationLat?: number | null;
  locationLng?: number | null;
  quotedPriceCents?: number | null;
};

delete (L.Icon.Default.prototype as any)._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-icon-2x.png",
  iconUrl: "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-icon.png",
  shadowUrl: "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-shadow.png",
});

// Types from @shared/schema are `any` (drizzle-stub). Fields are written out
// explicitly so they are actually checked. Do not replace with a schema import
// or intersect with one — `any & T` is `any`.
interface LinkedTicketInfo {
  link: TicketLink;
  ticket: Ticket | null;
  ticketType: { id: string; name: string; color: string | null; typeKey?: string | null; requiresInvoicing?: "true" | "false" } | null;
  currentStatus: {
    id: string; name: string; color: string | null;
    statusKey?: string | null;
    actionType?: "needs_action" | "waiting" | null;
    isFinal?: "true" | "false" | null;
  } | null;
  relationship: "source" | "target";
}

// Types from @shared/schema are `any` (drizzle-stub). Fields are written out
// explicitly so they are actually checked. Do not replace with a schema import
// or intersect with one — `any & T` is `any`.
interface TicketDetails {
  ticket: Ticket;
  hasOpenScheduleStop?: boolean;
  editAvailability?: TicketEditAvailability;
  archivedStatuses?: { id: string; name: string; statusKey?: string | null }[];
  ticketType: { id: string; name: string; color: string | null; typeKey?: string | null; requiresInvoicing?: "true" | "false" };
  statuses: {
    id: string;
    name: string;
    description: string | null;
    displayOrder: number;
    color: string | null;
    isFinal: "true" | "false";
    actionType: "needs_action" | "waiting";
    waitingCategory: "customer" | "vendor" | "internal" | "other" | null;
    statusKey?: string | null;
    fields: {
      id: string;
      statusId: string | null;
      fieldKey: string;
      fieldLabel: string;
      fieldType: "text" | "number" | "date" | "currency" | "select" | "textarea";
      isRequired: "true" | "false";
      options: string[] | null;
      displayOrder: number;
    }[];
  }[];
  fieldValues: TicketFieldValue[];
  statusHistory: TicketStatusHistory[];
  comments: ConversationComment[];
  customer: Customer;
  contract: Contract | null;
  contractServices: ContractService[];
  assignedUser: { id: string; email: string } | null;
  delegatedByUser: { id: string; email: string } | null;
  createdByUser?: { id: string; name: string | null } | null;
  linkedTickets: LinkedTicketInfo[];
}

const priorityConfig = {
  urgent: { color: "bg-red-500", textColor: "text-red-700 dark:text-red-400", label: "Urgent", bgColor: "bg-red-50 dark:bg-red-900/20" },
  high: { color: "bg-orange-500", textColor: "text-orange-700 dark:text-orange-400", label: "High", bgColor: "bg-orange-50 dark:bg-orange-900/20" },
  normal: { color: "bg-blue-500", textColor: "text-blue-700 dark:text-blue-400", label: "Normal", bgColor: "bg-blue-50 dark:bg-blue-900/20" },
  low: { color: "bg-gray-400", textColor: "text-gray-600 dark:text-gray-400", label: "Low", bgColor: "bg-gray-50 dark:bg-gray-900/20" },
};

interface CompanyUserWithDetails {
  companyUser: CompanyUser;
  user: UserType;
  isSuperAdmin: boolean;
}

const TYPE_ICON = {
  estimate_request: Calculator,
  project: Layers,
  task: ClipboardCheck,
  rfp_request: FilePlus,
  invoice: FileText,
  todo: Check,
} as const;

type MetaCell = {
  label: string;
  value?: string;
  dot?: string;
  node?: React.ReactNode;
  sub?: string;
};

export default function TicketDetail() {
  const { t } = useTranslation();
  const [, ticketParams] = useRoute("/dashboard/tickets/:id");
  const [matchPcRequest, pcRequestParams] = useRoute("/dashboard/projects/requests/:id");
  const [matchPcJob, pcJobParams] = useRoute("/dashboard/projects/jobs/:id");
  const projectCenterRouteKind = matchPcRequest ? "request" : matchPcJob ? "job" : null;
  const isProjectCenterRoute = projectCenterRouteKind !== null;
  const ticketId = ticketParams?.id ?? pcRequestParams?.id ?? pcJobParams?.id;
  const search = useSearch();
  const pcReturnUrl = validateProjectCenterReturnUrl(new URLSearchParams(search).get("return"));
  const pcOriginMeta = projectCenterOriginMeta(pcReturnUrl);
  const { toast } = useToast();
  const { user: currentUser } = useAuth();
  const invoiceCenter = useInvoiceCenterFeature(currentUser?.activeCompanyId, currentUser?.id, !!currentUser && canViewBilling(currentUser));
  const ticketInvoicePanel = useInvoiceSourcePanel(
    currentUser?.activeCompanyId ?? "",
    currentUser?.id ?? "",
    "ticket",
    ticketId ?? "",
    !!ticketId && invoiceCenter.enabled,
  );
  const livePrInvoice =
    ticketInvoicePanel.data?.invoices.find((i) => i.status === "draft" || i.status === "issued") ?? null;
  const acceptedTicketEstimate = ticketInvoicePanel.data?.acceptedEstimate ?? null;
  const [autoOpenProjectBilling, setAutoOpenProjectBilling] = useState<"work" | null>(() =>
    new URLSearchParams(search).get("bill") === "work" ? "work" : null,
  );
  useEffect(() => {
    if (new URLSearchParams(search).get("bill") === "work") {
      setAutoOpenProjectBilling("work");
    }
  }, [search]);
  useEffect(() => {
    if (!acceptedTicketEstimate) return;
    if (typeof window !== "undefined" && (window.location.hash === "#project-billing" || autoOpenProjectBilling === "work")) {
      const el = document.getElementById("project-billing");
      el?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    }
  }, [acceptedTicketEstimate, autoOpenProjectBilling]);
  
  const [showStatusDialog, setShowStatusDialog] = useState(false);
  const [pendingStatusId, setPendingStatusId] = useState<string | null>(null);
  const [skipScope, setSkipScope] = useState<string | null>(null);
  const [fieldInputs, setFieldInputs] = useState<Record<string, string>>({});
  const [statusNotes, setStatusNotes] = useState("");
  const [fixedStatusNote, setFixedStatusNote] = useState("");
  const [rfpLossScope, setRfpLossScope] = useState<string | null>(null);
  const [showEstimateLostDialog, setShowEstimateLostDialog] = useState(false);
  const [estimateLostError, setEstimateLostError] = useState<string | null>(null);
  const [creatingEstimateFromGuard, setCreatingEstimateFromGuard] = useState(false);
  const [activeTab, setActiveTab] = useState<"overview" | "workflow" | "comments" | "history" | "emails">("overview");
  const [showPropertyMaps, setShowPropertyMaps] = useState(false);
  const [showPhotos, setShowPhotos] = useState(false);
  const photoTriggerRef = useRef<HTMLButtonElement>(null);
  const [brokenPhotoUrls, setBrokenPhotoUrls] = useState<Set<string>>(() => new Set());
  const markPhotoBroken = useCallback((photoUrl: string) => {
    setBrokenPhotoUrls(previous => {
      if (previous.has(photoUrl)) return previous;
      return new Set(previous).add(photoUrl);
    });
  }, []);
  
  // Delegation state
  const [showDelegateDialog, setShowDelegateDialog] = useState(false);
  const [delegateTargetId, setDelegateTargetId] = useState<string | null>(null);
  
  // Step-back state
  const [showStepBackDialog, setShowStepBackDialog] = useState(false);
  const [stepBackNotes, setStepBackNotes] = useState("");
  const [stepBackInvoiceWarning, setStepBackInvoiceWarning] = useState<{
    invoiceTicketId: string;
    invoiceTicketTitle: string;
    isCompleted: boolean;
  } | null>(null);
  
  
  // Completion email recipient state (multi-select)
  const [selectedRecipientEmails, setSelectedRecipientEmails] = useState<Set<string>>(new Set());

  // Unified Record work dialog state (TJ2)
  const [recordWorkMode, setRecordWorkMode] = useState<RecordWorkMode | null>(null);

  // Preview email dialog state
  const [showPreviewDialog, setShowPreviewDialog] = useState(false);
  const [previewHtml, setPreviewHtml] = useState('');

  // Delete ticket state
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);

  // Create Invoice Ticket dialog state
  const [showCreateInvoiceDialog, setShowCreateInvoiceDialog] = useState(false);
  const [createInvoiceTitle, setCreateInvoiceTitle] = useState("");
  
  // Edit ticket state
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [editCustomer, setEditCustomer] = useState<Customer | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<{
    customerId: string | null;
    assignedToId: string | null;
    ticketTypeId: string;
    workType: TaskWork;
    title: string;
    description: string;
    priority: "low" | "normal" | "high" | "urgent";
    dueDate: Date | undefined;
    workCompletedDate: Date | undefined;
    invoiceCategory: "general_maintenance" | "snow" | null;
    crewId: string | null;
    routeOrder: string;
    locationLabel: string;
    locationDescription: string;
    locationLat: number | null;
    locationLng: number | null;
    quotedPrice: string;
  }>({
    customerId: null,
    assignedToId: null,
    ticketTypeId: "",
    workType: "contract",
    title: "",
    description: "",
    priority: "normal",
    dueDate: undefined,
    workCompletedDate: undefined,
    invoiceCategory: null,
    crewId: null,
    routeOrder: "",
    locationLabel: "",
    locationDescription: "",
    locationLat: null,
    locationLng: null,
    quotedPrice: "",
  });
  const editOriginal = useRef<typeof editForm | null>(null);

  // Workflow stepper: which step's detail panel is showing (null = follow the current
  // status), and whether the collapsed long-workflow rail has been expanded.
  const [selectedStatusId, setSelectedStatusId] = useState<string | null>(null);
  const [stepperExpanded, setStepperExpanded] = useState(false);

  // Navigation for redirects
  const [, setLocation] = useLocation();
  const sameInvoiceCompany = useCompanyGuard(currentUser?.activeCompanyId ?? "");

  const moveLegacyInvoiceMutation = useMutation({
    mutationFn: async () => {
      const captured = currentUser?.activeCompanyId ?? "";
      return { result: await moveLegacyInvoiceToCenter(captured, ticketId!), captured };
    },
    onSuccess: ({ result, captured }) => {
      if (!sameInvoiceCompany(captured)) return;
      const uid = currentUser?.id ?? "";
      if (captured && uid) {
        storeInvoiceDetail(captured, uid, result.invoice);
        invalidateInvoiceSources(captured, uid);
        queryClient.invalidateQueries({ queryKey: invoiceKeys.all(captured, uid) });
      }
      for (const key of ["/api/pending-invoices", "/api/tickets/my", "/api/tickets", "/api/dashboard/sections"]) {
        queryClient.invalidateQueries({ queryKey: [key] });
      }
      queryClient.invalidateQueries({ queryKey: ["/api/tickets", ticketId] });
      if (result.parentTicketId) {
        queryClient.invalidateQueries({ queryKey: ["/api/tickets", result.parentTicketId] });
      }
      toast({ title: t("invoiceCenter.legacyMove.movedToast", { number: result.invoiceNumber }) });
      if (result.parentTicketId) {
        setLocation(isProjectCenterRoute
          ? projectCenterJobHref(result.parentTicketId, pcReturnUrl)
          : `/dashboard/tickets/${encodeURIComponent(result.parentTicketId)}`);
      } else {
        setLocation(invoiceEditorPath(result.invoice.id));
      }
    },
    onError: (error: Error) => {
      toast({
        title: t("invoiceCenter.legacyMove.failedTitle"),
        description: invoiceErrorMessage(error, t),
        variant: "destructive",
      });
    },
  });
  
  // Check if current user can reassign or delegate tickets (admin, office, or super admin)
  const canReassign = currentUser?.accessRole === "admin" || currentUser?.isSuperAdminBool;
  const canDelegate = currentUser?.accessRole === "admin" || currentUser?.accessRole === "office" || currentUser?.isSuperAdminBool;
  
  // Check if current user can delete tickets (admin or office)
  const canDelete = currentUser?.accessRole === "admin" || currentUser?.accessRole === "office" || currentUser?.isSuperAdminBool;
  
  const canEdit = currentUser?.accessRole === "admin" || currentUser?.isSuperAdminBool;
  const isAdminOrOffice = currentUser?.accessRole === "admin" || currentUser?.accessRole === "office" || currentUser?.isSuperAdminBool;
  const canRecordWork = !!(isAdminOrOffice || currentUser?.activeTags?.includes("billing"));
  const rolesWithoutCustomerAccess = ["field", "irrigation_manager", "shop_manager", "landscape_supervisor", "crew_supervisor"];
  const canViewCustomer = !rolesWithoutCustomerAccess.includes(currentUser?.activeRole || "");
  const editCompanyId = currentUser?.activeCompanyId;
  useEffect(() => { setShowEditDialog(false); editOriginal.current = null; }, [ticketId, editCompanyId, currentUser?.id]);

  const { data: crewsList = [] } = useQuery<CrewSelectOption[]>({
    queryKey: ["/api/crews"],
    enabled: showEditDialog && !!isAdminOrOffice,
  });
  const editTypesQuery = useQuery<EditTypeChoice[]>({
    queryKey: ["/api/ticket-types", editCompanyId, "edit"],
    enabled: showEditDialog && !!isAdminOrOffice && !!editCompanyId,
    queryFn: ({ signal }) => apiRequest("GET", "/api/ticket-types", undefined, {
      signal, headers: { "X-Company-Id": editCompanyId! },
    }).then(r => r.json()),
  });

  const detailsKey = ["/api/tickets", ticketId, "details", currentUser?.activeCompanyId, currentUser?.id] as const;
  const { data: details, isLoading, isFetching: detailsFetching, isError: detailsError } = useQuery<TicketDetails>({
    queryKey: detailsKey,
    queryFn: async () => {
      const companyId = currentUser?.activeCompanyId;
      const res = await fetch(`/api/tickets/${ticketId}/details`, {
        credentials: "include", headers: companyId ? { "X-Company-Id": companyId } : undefined,
      });
      if (!res.ok) throw new Error("Failed to load ticket");
      return res.json();
    },
    enabled: !!ticketId,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: query => query.state.data?.ticketType?.typeKey === "rfp_request" ? 60_000 : false,
  });

  const canReadEstimate = ["admin", "office"].includes(currentUser?.accessRole ?? "") && !!currentUser?.activeCompanyId;
  const linkedEstimateQuery = useQuery<EstimateTicketSummaryDto | null>({
    queryKey: ["/api/estimates", "by-ticket", currentUser?.activeCompanyId ?? "", currentUser?.id, currentUser?.activeRole, ticketId],
    queryFn: ({ signal }) => fetchJson(`/api/estimates/by-ticket/${encodeURIComponent(ticketId!)}`, currentUser!.activeCompanyId!, signal),
    enabled: !!ticketId && canReadEstimate && isSeededTicketType(details?.ticketType, "estimate_request"),
    staleTime: 0,
    retry: false,
  });
  const linkedEstimate = linkedEstimateQuery.data ?? null;

  const { data: ticketWork } = useQuery<TicketWorkDto>({
    queryKey: ["/api/tickets", ticketId, "work", currentUser?.activeCompanyId, currentUser?.id],
    queryFn: async () => {
      const companyId = currentUser?.activeCompanyId;
      const res = await fetch(`/api/tickets/${ticketId}/work`, {
        credentials: "include",
        headers: companyId ? { "X-Company-Id": companyId } : undefined,
      });
      if (!res.ok) throw new Error("Failed to load ticket work");
      return res.json();
    },
    enabled: !!ticketId && !!currentUser?.activeCompanyId && canRecordWork,
    staleTime: 0,
  });

  // Scheduled-capable by stable status identity (never display name or current status).
  const scheduledCapable = !!details?.statuses?.some(s => s.statusKey === "scheduled");
  // Visits endpoints are admin/office/field_manager only; other roles never query them.
  const canViewVisits = ["admin", "office", "field_manager"].includes(currentUser?.accessRole ?? "");
  const visitGuard = useTicketOpenVisitGuard(currentUser?.activeCompanyId, ticketId, scheduledCapable && canViewVisits);
  // Unknown (loading/failed) is never treated as "no open visits".
  const lockSchedule = scheduledCapable && (!canViewVisits || !visitGuard || visitGuard.state === "unknown" || visitGuard.hasOpen);


  // Fetch customer rate sheet for Invoice tickets
  const { data: rateSheet } = useQuery<CustomerRateSheet | null>({
    queryKey: ["/api/customers", details?.customer?.id, "rate-sheet"],
    enabled: !!details?.customer?.id && isSeededTicketType(details?.ticketType, "invoice"),
  });

  const fieldRoles = ["field", "field_manager", "chemical_manager", "irrigation_manager", "shop_manager", "landscape_supervisor"];
  const isFieldRole = fieldRoles.includes(currentUser?.activeRole || "");
  const ticketsBreadcrumbHref = isFieldRole || currentUser?.activeRole === "crew_supervisor" ? "/dashboard/tickets/my" : "/dashboard/tickets";
  const returnToRfps = isSeededTicketType(details?.ticketType, "rfp_request") &&
    new URLSearchParams(search).get("from") === "rfps";
  useRfpReturn(returnToRfps, setLocation);
  // Estimate Request tickets (and the projects they become) live in the Project Center, which only admin and office can open.
  const returnToProjectCenter = (isProjectCenterRoute || isSeededTicketType(details?.ticketType, "estimate_request")) &&
    ["admin", "office"].includes(currentUser?.accessRole ?? "");
  const projectCenterBackHref = pcReturnUrl ?? "/dashboard/projects";
  const projectCenterBackLabel = pcReturnUrl
    ? t("ticketDetail.backToStep", { step: t(pcOriginMeta.labelKey) })
    : t("ticketDetail.backToProjectCenter");
  const projectCenterRailKey = pcReturnUrl
    ? pcOriginMeta.railKey
    : projectCenterRouteKind === "request"
      ? "requests"
      : projectCenterRouteKind === "job"
        ? "work"
        : "all";
  const projectCenterOriginForChildren = returnToProjectCenter
    ? (pcReturnUrl ?? (projectCenterRouteKind === "request" ? FLOW_STEP.requests.href : "/dashboard/projects"))
    : null;

  const breadcrumbs = useMemo(() => {
    const ticketLabel = details?.ticket?.title || t('common.loading');
    if (returnToRfps) {
      return [{ label: t("bids.title"), href: "/dashboard/bids" }, { label: ticketLabel }];
    }
    if (returnToProjectCenter) {
      const items: { label: string; href?: string }[] = [{ label: t("projectCenter.title"), href: "/dashboard/projects" }];
      if (pcReturnUrl && pcOriginMeta.href !== "/dashboard/projects") {
        items.push({ label: t(pcOriginMeta.labelKey), href: pcOriginMeta.href });
      } else if (projectCenterRouteKind === "request") {
        items.push({ label: t("projectCenter.steps.requests"), href: FLOW_STEP.requests.href });
      } else if (projectCenterRouteKind === "job") {
        items.push({ label: t("projectCenter.steps.work"), href: FLOW_STEP.work.href });
      }
      items.push({ label: ticketLabel });
      return items;
    }
    return [{ label: t('ticketDetail.breadcrumb'), href: ticketsBreadcrumbHref }, { label: ticketLabel }];
  }, [details?.ticket?.title, returnToRfps, returnToProjectCenter, pcReturnUrl, pcOriginMeta, projectCenterRouteKind, ticketsBreadcrumbHref, t]);

  useSetBreadcrumbs(breadcrumbs, [breadcrumbs]);

  useEffect(() => {
    const ticketTitle = details?.ticket?.title || (details?.ticket?.id ? `Ticket #${details.ticket.id}` : null);
    if (!ticketTitle) return;
    const customerName = details?.customer?.name;
    if (customerName) {
      document.title = `${ticketTitle} \u2014 ${customerName} | High Plains Property Maintenance`;
    } else {
      document.title = `${ticketTitle} | High Plains Property Maintenance`;
    }
    return () => {
      document.title = "High Plains Property Maintenance";
    };
  }, [details?.ticket?.title, details?.ticket?.id, details?.customer?.name]);

  // Fetch company users for reassignment/delegation/completion-form dropdowns
  const { data: companyUsersData = [] } = useQuery<CompanyUserWithDetails[]>({
    queryKey: ["/api/companies/users"],
    enabled: canReassign || canDelegate || isAdminOrOffice,
  });

  // Build team members list for assignment dropdown - include all users
  const teamMembers = useMemo(() => {
    return companyUsersData
      .filter(item => item.user)
      .map(item => ({
        id: item.user.id,
        name: item.user.name || item.user.email,
        email: item.user.email,
        role: item.companyUser.role,
      }));
  }, [companyUsersData]);

  // Mutation to reassign ticket
  const reassignMutation = useMutation({
    mutationFn: async (newAssigneeId: string | null) => {
      return apiRequest("PATCH", `/api/tickets/${ticketId}`, {
        assignedToId: newAssigneeId,
      });
    },
    onSuccess: () => {
      invalidateTicketScheduling(queryClient, ticketId, details?.ticket.customerId);
      toast({ title: t('ticketDetail.reassigned') });
    },
    onError: (error: Error) => {
      if (handleMultipleVisits(error, toast)) return;
      toast({ title: t('ticketDetail.reassignFailed'), description: error.message, variant: "destructive" });
    },
  });

  // Mutation to delegate ticket
  const delegateMutation = useMutation({
    mutationFn: async (targetUserId: string) => {
      return apiRequest("PATCH", `/api/tickets/${ticketId}`, {
        assignedToId: targetUserId,
        delegatedById: currentUser?.id,
      });
    },
    onSuccess: () => {
      invalidateTicketScheduling(queryClient, ticketId, details?.ticket.customerId);
      setShowDelegateDialog(false);
      setDelegateTargetId(null);
      toast({ title: t('ticketDetail.delegated') });
    },
    onError: (error: Error) => {
      if (handleMultipleVisits(error, toast)) return;
      toast({ title: t('ticketDetail.reassignFailed'), description: error.message, variant: "destructive" });
    },
  });

  // Mutation to delete ticket
  const deleteTicketMutation = useMutation({
    mutationFn: async () => {
      return apiRequest("DELETE", `/api/tickets/${ticketId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tickets"] });
      queryClient.invalidateQueries({ queryKey: ["/api/tickets/my"] });
      queryClient.invalidateQueries({ queryKey: ["/api/customers"] });
      toast({ title: t('ticketDetail.deleted') });
      const origin = (new URLSearchParams(window.location.search).get(RETURN_MARKER) === "1" || returnToProjectCenter) && ticketId
        ? consumeTicketOrigin(ticketId) : null;
      sessionStorage.removeItem("ticketsList_scrollPosition");
      if (origin) {
        sessionStorage.setItem(RETURN_SCROLL_KEY, String(origin.scrollTop));
      } else {
        sessionStorage.removeItem(RETURN_SCROLL_KEY);
      }
      if (returnToProjectCenter) {
        setLocation(pcReturnUrl ?? origin?.url ?? "/dashboard/projects");
      } else {
        setLocation(origin?.url ?? "/dashboard/tickets");
      }
    },
    onError: (error: Error) => {
      toast({ title: t('tickets.deleteFailed'), description: error.message, variant: "destructive" });
    },
  });

  const createInvoiceMutation = useMutation({
    mutationFn: async () => {
      return apiRequest("POST", `/api/tickets/${ticketId}/create-invoice`, { title: createInvoiceTitle.trim() });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tickets", ticketId, "details"] });
      setShowCreateInvoiceDialog(false);
      toast({ title: "Invoice ticket created", description: "The invoice ticket has been linked to this ticket." });
    },
    onError: (error: Error) => {
      toast({ title: "Failed to create invoice ticket", description: error.message, variant: "destructive" });
    },
  });

  const startInvoiceMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/tickets/${ticketId}/start-invoice`, {}, {
        headers: currentUser?.activeCompanyId ? { "X-Company-Id": currentUser.activeCompanyId } : undefined,
      });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tickets", ticketId, "details"] });
      queryClient.invalidateQueries({ queryKey: ["/api/tickets", ticketId, "work"] });
      queryClient.invalidateQueries({ queryKey: ["/api/tickets"] });
      if (currentUser?.activeCompanyId && currentUser?.id) {
        invalidateInvoiceSources(currentUser.activeCompanyId, currentUser.id);
      }
      toast({ title: t("ticketInvoice.startedToast") });
    },
    onError: (error: Error) => {
      toast({
        title: t("ticketInvoice.startFailed"),
        description: extractApiErrorMessage(error) ?? error.message,
        variant: "destructive",
      });
    },
  });

  // Bind both writes to the company and ticket that initiated Save.
  const editQueryClient = useQueryClient();
  function refreshTicketEdit(updates: TicketEditUpdate, typeChanged: boolean, target: {
    id: string; companyId?: string; oldCustomerId: string | null;
  }) {
    invalidateTicketScheduling(editQueryClient, target.id, target.oldCustomerId);
    if (updates.customerId) {
      if (target.oldCustomerId) void editQueryClient.invalidateQueries({ queryKey: ["/api/customers", target.oldCustomerId] });
      void editQueryClient.invalidateQueries({ queryKey: ["/api/customers", updates.customerId] });
    }
    if (typeChanged || updates.customerId || updates.assignedToId !== undefined) {
      for (const key of ["/api/estimates/board", "/api/bids/board", "/api/scheduling/queue"]) {
        void editQueryClient.invalidateQueries({ queryKey: [key] });
      }
      setSelectedStatusId(null);
      setStepperExpanded(false);
    }
    if (target.companyId && ("locationLabel" in updates || "locationDescription" in updates || updates.customerId)) {
      void refreshWorkLocation(editQueryClient, { companyId: target.companyId, ticketId: target.id });
    }
  }
  function editReason(reason: TicketEditReason) {
    return t(`ticketEdit.reason.${reason}`, { defaultValue: TICKET_EDIT_REASONS[reason] });
  }
  const editTicketMutation = useMutation({
    mutationFn: async ({ updates, conversion, original, target, checkScheduling }: {
      updates: TicketEditUpdate; conversion?: ChangeTicketTypeBody; original: typeof editForm;
      target: { id: string; companyId?: string; oldCustomerId: string | null };
      checkScheduling: boolean;
    }) => {
      const path = `/api/tickets/${target.id}`;
      const headers = target.companyId ? { "X-Company-Id": target.companyId } : undefined;
      const patch = { ...updates };
      let schedulingSkipped = false;
      if (checkScheduling) {
        schedulingSkipped = !canViewVisits;
        if (!schedulingSkipped) {
          try { schedulingSkipped = (await fetchTicketVisits(target.id, target.companyId)).some(isOpenVisit); }
          catch { schedulingSkipped = true; }
        }
        if (schedulingSkipped) {
          delete patch.routeOrder;
          delete patch.dueDate;
          delete patch.crewId;
        }
      }
      let converted: ChangeTicketType200 | undefined;
      if (conversion) {
        converted = await apiRequest("POST", `${path}/change-type`, conversion, {
          headers: { ...headers, "X-Ticket-Type-Id": original.ticketTypeId },
        }).then(r => r.json());
      }
      try {
        if (Object.keys(patch).length) await apiRequest("PATCH", path, patch, {
          headers: { ...headers, "X-Ticket-Type-Id": converted?.ticketTypeId ?? original.ticketTypeId },
        });
      } catch (error) {
        return { converted, patch, schedulingSkipped, patchError: error };
      }
      return { converted, patch, schedulingSkipped };
    },
    onSuccess: ({ converted, patchError, patch, schedulingSkipped }, { original, target }) => {
      if (patchError) {
        if (converted) {
          // This committed already. Retry only the remaining ordinary fields.
          if (editOriginal.current === original) editOriginal.current = { ...original, ticketTypeId: converted.ticketTypeId,
            workType: converted.workType === "extra_work" ? "extra_work" : "contract" };
          refreshTicketEdit({}, true, target);
        }
        if (editOriginal.current) showTicketEditFailure(patchError, !!converted);
        return;
      }
      refreshTicketEdit(patch, !!converted, target);
      if (editOriginal.current === original) setShowEditDialog(false);
      if (schedulingSkipped) toast({ title: t("ticketEdit.schedulingSkipped") });
      else toast({ title: t('ticketDetail.updated') });
    },
    onError: error => showTicketEditFailure(error, false, true),
  });
  function showTicketEditFailure(error: unknown, partial: boolean, conversionFailed = false) {
    if (!partial && error instanceof Error && handleMultipleVisits(error, toast, { close: () => setShowEditDialog(false) })) return;
    const { status, code, message } = parseApiValidationError(error);
    const reason = code === "BILLING_LOCKED" ? "TICKET_EDIT_BILLING_LOCKED" :
      code && (code !== "SCHEDULE_REQUIRED" || conversionFailed) && Object.hasOwn(TICKET_EDIT_REASONS, code) ? code as TicketEditReason : undefined;
    const explanation = reason ? editReason(reason) : message ?? t("tickets.unexpectedError");
    const text = partial ? t("ticketEdit.partialSave", { reason: explanation }) :
      conversionFailed ? t("ticketEdit.conversionFailed", { reason: explanation }) : explanation;
    setEditError(text);
    if (status === 409 || status === 403) void editQueryClient.invalidateQueries({ queryKey: ["/api/tickets", ticketId, "details"] });
    toast({ title: t("ticketEdit.saveFailed"), description: text, variant: "destructive" });
  }

  const updateBillingMutation = useMutation({
    mutationFn: (billable: boolean) => apiRequest("PATCH", `/api/tickets/${ticketId}`, {
      workType: billable ? "extra_work" : "contract",
      billingBehavior: billable ? "invoice_required" : "no_invoice",
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tickets"] });
      queryClient.invalidateQueries({ queryKey: ["/api/tickets/my"] });
      queryClient.invalidateQueries({ queryKey: ["/api/pending-invoices"] });
      queryClient.invalidateQueries({ queryKey: ["/api/dashboard/sections"] });
      if (details?.ticket.customerId) {
        queryClient.invalidateQueries({ queryKey: ["/api/customers", details.ticket.customerId, "tickets"] });
      }
      toast({ title: t('ticketDetail.updated') });
    },
    onError: (error: Error) => {
      toast({
        title: t('tickets.unexpectedError'),
        description: taskValidationMessage(error) ?? extractApiErrorMessage(error) ?? error.message,
        variant: "destructive",
      });
    },
  });

  const updateStatusMutation = useMutation({
    mutationFn: async ({
      statusId,
      notes,
      confirmDeleteInvoice,
      fieldValues: stepFieldValues,
      lossReason,
    }: {
      statusId: string;
      notes?: string;
      confirmDeleteInvoice?: boolean;
      fieldValues?: { fieldId: string; value: string }[];
      lossReason?: string;
    }) => {
      const body: Record<string, unknown> = {
        currentStatusId: statusId,
        statusChangeNotes: notes,
      };
      if (lossReason) {
        body.lossReason = lossReason;
      }
      if (confirmDeleteInvoice) {
        body.confirmDeleteInvoice = true;
      }
      if (stepFieldValues && stepFieldValues.length > 0) {
        body.fieldValues = stepFieldValues;
      }
      
      const res = await fetch(`/api/tickets/${ticketId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(currentUser?.activeCompanyId ? { "X-Company-Id": currentUser.activeCompanyId } : {}) },
        body: JSON.stringify(body),
        credentials: "include",
      });
      
      if (res.status === 409) {
        const data = await res.json();
        if (data.error === "INVOICE_COMPLETED") {
          throw { isInvoiceConflict: true, ...data };
        }
        throw new Error(`409: ${data.message || "Conflict"}`);
      }
      
      if (res.status === 422) {
        throw new Error(`422: ${await res.text()}`);
      }

      if (!res.ok) {
        const text = (await res.text()) || res.statusText;
        throw new Error(`${res.status}: ${text}`);
      }
      
      return res;
    },
    onSuccess: (_res, variables) => {
      const fromKey = details?.statuses?.find(s => s.id === details.ticket.currentStatusId)?.statusKey ?? null;
      const toKey = details?.statuses?.find(s => s.id === variables.statusId)?.statusKey ?? null;
      const schedulingKeys = new Set(["ready_to_schedule", "scheduled"]);
      const touchedScheduling = schedulingKeys.has(fromKey ?? "") || schedulingKeys.has(toKey ?? "");
      const billingKeys = new Set(["ready_for_billing", "invoicing", "closed_won"]);
      const touchedBilling = billingKeys.has(fromKey ?? "") || billingKeys.has(toKey ?? "");

      invalidateTicketStatusChange(editQueryClient, ticketId, {
        customerId: details?.ticket.customerId,
        touchedScheduling,
      });
      if (touchedBilling && currentUser?.activeCompanyId && currentUser.id) {
        invalidateInvoiceSources(currentUser.activeCompanyId, currentUser.id);
      }
      if (isSeededTicketType(details?.ticketType, "estimate_request")) {
        queryClient.invalidateQueries({ queryKey: ["/api/tickets", ticketId, "proposals"] });
      }
      setShowStatusDialog(false);
      setPendingStatusId(null);
      setShowEstimateLostDialog(false);
      setEstimateLostError(null);
      setFieldInputs({});
      setStatusNotes("");
      setFixedStatusNote("");
      setStepBackInvoiceWarning(null);
      toast({ title: t('ticketDetail.statusUpdated') });
    },
    onError: (error: any) => {
      if (error?.isInvoiceConflict) {
        setStepBackInvoiceWarning({
          invoiceTicketId: error.invoiceTicketId,
          invoiceTicketTitle: error.invoiceTicketTitle,
          isCompleted: true,
        });
        return;
      }
      if (/^(409|422):/.test(error.message ?? "")) invalidateSchedulingEverywhere(queryClient, { ticketId });
      toast({ title: t('tickets.unexpectedError'), description: taskValidationMessage(error) ?? extractApiErrorMessage(error) ?? error.message, variant: "destructive" });
    },
  });

  const rfpFieldSaveKey = [...detailsKey, "save-rfp-field"];
  const isRfp = isSeededTicketType(details?.ticketType, "rfp_request");
  const supportsDocuments = isRfp || isSeededTicketType(details?.ticketType, "estimate_request");
  const workflowFieldLabel = (field: { fieldKey: string; fieldLabel: string }) =>
    isRfp && field.fieldKey === "proposal_due_date" && field.fieldLabel === "Response due"
      ? t("newTicket.responseDue") : field.fieldLabel;
  const saveFieldValueMutation = useMutation({
    mutationKey: isRfp ? rfpFieldSaveKey : undefined,
    mutationFn: async ({ fieldId, value }: { fieldId: string; value: string }) => {
      const companyId = currentUser?.activeCompanyId;
      const res = await apiRequest("PUT", `/api/tickets/${ticketId}/field-values/${fieldId}`, { value },
        isRfp && companyId ? { headers: { "X-Company-Id": companyId } } : undefined);
      return isRfp ? await res.json() as TicketFieldValue : undefined;
    },
    onSuccess: async saved => {
      if (saved) {
        // A details poll started before the save must not overwrite the committed answer.
        await editQueryClient.cancelQueries({ queryKey: detailsKey });
        editQueryClient.setQueryData<TicketDetails>(detailsKey, previous => previous && ({
          ...previous,
          fieldValues: [...previous.fieldValues.filter(fv => fv.fieldId !== saved.fieldId), saved],
        }));
      }
      void editQueryClient.invalidateQueries({ queryKey: ["/api/tickets", ticketId, "details"] });
    },
  });
  const savingRfpFields = useIsMutating({ mutationKey: rfpFieldSaveKey, exact: true }) > 0;

  const { data: emailLogs = [] } = useQuery<EmailLogWithDetails[]>({
    queryKey: ["/api/email-logs", { ticketId }],
    queryFn: async () => {
      const res = await fetch(`/api/email-logs?ticketId=${ticketId}`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
    enabled: !!ticketId && isAdminOrOffice,
  });

  const resendEmailMutation = useMutation({
    mutationFn: async (emailLogId: string) => {
      return apiRequest("POST", `/api/email-logs/${emailLogId}/resend`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/email-logs", { ticketId }] });
      toast({ title: t('ticketDetail.emailResent') });
    },
    onError: () => {
      toast({ title: t('tickets.unexpectedError'), variant: "destructive" });
    },
  });

  const showProposals = isAdminOrOffice && !!details?.ticket;

  const { data: linkedProposals = [], isLoading: proposalsLoading, isError: proposalsError } = useQuery<ProposalWithDetails[]>({
    queryKey: ["/api/tickets", ticketId, "proposals", editCompanyId, currentUser?.id, currentUser?.activeRole],
    queryFn: ({ signal }) => apiRequest("GET", `/api/tickets/${ticketId}/proposals`, undefined, {
      signal, headers: { "X-Company-Id": editCompanyId! },
    }).then(r => r.json()),
    enabled: showProposals && !!ticketId && !!editCompanyId,
    staleTime: 0,
  });

  const { data: linkedCrewWorksheets = [] } = useQuery<import("@shared/schema").CrewWorksheetWithDetails[]>({
    queryKey: ["/api/tickets", ticketId, "crew-worksheets"],
    queryFn: async () => {
      const res = await fetch(`/api/tickets/${ticketId}/crew-worksheets`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
    enabled: !!ticketId,
    staleTime: 0,
  });

  const customerId = details?.ticket?.customerId;
  const { data: customerContacts = [] } = useQuery<Contact[]>({
    queryKey: ["/api/customers", customerId, "contacts"],
    queryFn: async () => {
      const res = await fetch(`/api/customers/${customerId}/contacts`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
    enabled: !!customerId && isAdminOrOffice,
  });

  const contactEmailOptions = useMemo(() => {
    const options: { label: string; email: string; isPrimary: boolean }[] = [];
    for (const contact of customerContacts) {
      if (contact.emails && contact.emails.length > 0) {
        for (const email of contact.emails) {
          options.push({
            label: `${contact.name} — ${email}`,
            email,
            isPrimary: contact.isPrimary === "true",
          });
        }
      }
    }
    return options;
  }, [customerContacts]);

  useEffect(() => {
    if (contactEmailOptions.length > 0 && selectedRecipientEmails.size === 0) {
      const primaryEmails = contactEmailOptions.filter(o => o.isPrimary).map(o => o.email);
      if (primaryEmails.length > 0) {
        setSelectedRecipientEmails(new Set(primaryEmails));
      } else {
        setSelectedRecipientEmails(new Set([contactEmailOptions[0].email]));
      }
    }
  }, [contactEmailOptions]);

  const sendCompletionEmailMutation = useMutation({
    mutationFn: async ({ toEmails, resend }: { toEmails: string[]; resend?: boolean }) => {
      return apiRequest("POST", `/api/tickets/${ticketId}/send-completion-email`, { toEmails, resend });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/email-logs", { ticketId }] });
      queryClient.invalidateQueries({ queryKey: ["/api/tickets", ticketId, "details"] });
      toast({ title: t('ticketDetail.completionEmailSent') });
    },
    onError: (err: any) => {
      const raw: string = err?.message || '';
      let displayMsg = t('ticketDetail.completionEmailFailed');
      const jsonMatch = raw.match(/\d+: (.+)/);
      if (jsonMatch) {
        try {
          const parsed = JSON.parse(jsonMatch[1]);
          if (parsed?.error) displayMsg = parsed.error;
        } catch {
          displayMsg = jsonMatch[1];
        }
      }
      toast({ title: displayMsg, variant: "destructive" });
    },
  });

  const previewEmailMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/tickets/${ticketId}/preview-completion-email`, {
        method: 'POST',
        credentials: 'include',
      });
      if (!res.ok) throw new Error(await res.text());
      return res.text();
    },
    onSuccess: (html) => {
      setPreviewHtml(html);
      setShowPreviewDialog(true);
    },
    onError: (err: any) => {
      toast({ title: err?.message || t('ticketDetail.previewFailed'), variant: "destructive" });
    },
  });

  const { data: completionPhotoUrls = [] } = useQuery<{ key: string; url: string }[]>({
    queryKey: ["/api/tickets", ticketId, "photo-urls"],
    queryFn: async () => {
      const res = await fetch(`/api/tickets/${ticketId}/photo-urls`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
    enabled: !!ticketId,
  });

  const { data: allTickets = [] } = useQuery<{ id: string; title: string }[]>({
    queryKey: ["/api/tickets"],
    select: (data: any[]) => data
      .filter((t: any) => t.id !== ticketId)
      .map((t: any) => ({ id: t.id, title: t.title || t.id }))
      .slice(0, 200),
    enabled: isAdminOrOffice,
    staleTime: 60000,
  });

  const wrapShell = (content: React.ReactNode) => isProjectCenterRoute
    ? <SectionRailLayout rail={<ProjectCenterRail activeKey={projectCenterRailKey} />}>{content}</SectionRailLayout>
    : <>{content}</>;

  if (isLoading || !details) {
    return wrapShell(
      <div className="flex items-center justify-center min-h-[50vh]">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const { ticket, ticketType, statuses, fieldValues, statusHistory, comments, customer, contract, contractServices = [], assignedUser, delegatedByUser, linkedTickets = [] } = details;
  const ticketPin = ticket.locationLat != null && ticket.locationLng != null
    ? [ticket.locationLat, ticket.locationLng] as [number, number] : null;
  const editCustomerPin = editCustomer?.locationLat != null && editCustomer?.locationLng != null
    ? [editCustomer.locationLat, editCustomer.locationLng] as [number, number] : null;
  const editPropertyAddress = editCustomer
    ? [editCustomer.street, [editCustomer.city, editCustomer.state, editCustomer.zip].filter(Boolean).join(" ")].filter(Boolean).join("\n") : "";
  const pinMatchesPreviousCustomer = editForm.customerId !== editOriginal.current?.customerId &&
    customer?.locationLat != null && customer?.locationLng != null &&
    editForm.locationLat === customer.locationLat && editForm.locationLng === customer.locationLng;
  const customerEditReason = !isAdminOrOffice ? "TICKET_EDIT_PERMISSION" : details.editAvailability?.customer;
  const typeEditReason = !isAdminOrOffice ? "TICKET_EDIT_PERMISSION" : details.editAvailability?.type;
  const activeEditTypes = (editTypesQuery.data ?? []).filter(type => type.isActive === "true");
  const editTypes = TICKET_CREATION_TYPE_KEYS.flatMap(key => {
    const type = findSeededTicketType(activeEditTypes, key);
    return type ? [{ ...type, key }] : [];
  });
  const selectedEditType = editTypes.find(type => type.id === editForm.ticketTypeId) ?? ticketType;
  const editIsTask = isSeededTicketType(selectedEditType, "task");
  const priority = priorityConfig[ticket.priority as keyof typeof priorityConfig] || priorityConfig.normal;
  const currentStatus = statuses.find(s => s.id === ticket.currentStatusId);
  const isTask = isSeededTicketType(ticketType, "task");
  const billingLocked = currentStatus?.statusKey === "ready_for_billing" || currentStatus?.statusKey === "closed_won";
  const sortedStatuses = taskWorkflowStatuses(
    [...statuses].sort((a, b) => a.displayOrder - b.displayOrder),
    ticketType, ticket.billingBehavior,
  );
  const sortedCurrentIndex = sortedStatuses.findIndex(s => s.id === ticket.currentStatusId);

  const displayType = resolveDisplayTicketType(ticketType, currentStatus?.statusKey)!;
  const hue = typeHueVarFor(displayType, currentStatus?.statusKey);
  const typeIconKey = (Object.keys(TYPE_ICON) as Array<keyof typeof TYPE_ICON>)
    .find(key => isSeededTicketType(displayType, key));
  const TypeIcon = typeIconKey ? TYPE_ICON[typeIconKey] : ClipboardList;
  
  const rfpStatus = (key: string) => statuses.find(s => s.statusKey === key);
  const rfpStage = isRfp ? currentStatus?.statusKey : undefined;
  const atRfpOnboarding = rfpStage === "onboarding";
  const rfpOnboarding = isRfp ? rfpStatus("onboarding") : undefined;
  const rfpLost = isRfp ? rfpStatus("closed_lost") : undefined;
  const rfpLossReasons = rfpLost?.fields.find(f => f.fieldKey === "loss_reason")?.options;

  const getNextStatus = () => {
    if (isRfp) {
      if (!currentStatus) return undefined;
      if (rfpStage === "reviewing" || rfpStage === "waiting_info") return rfpStatus("site_visit");
      if (atRfpOnboarding) return rfpStatus("closed_won");
      return sortedStatuses.slice(sortedCurrentIndex + 1).find(s => s.statusKey !== "waiting_info" && s.statusKey !== "closed_lost");
    }
    if (isTask && ticket.billingBehavior !== "invoice_required" && currentStatus?.statusKey === "work_completed") {
      return statuses.find(status => status.statusKey === "closed_won");
    }
    // Use sorted index to find next status in order
    // Keep the former manual skip path. Estimate delivery still advances the
    // ticket through its existing lifecycle mapping.
    const nextInOrder = sortedStatuses[sortedCurrentIndex + 1];
    const defaultNext = isSeededTicketType(ticketType, "estimate_request") && isSeededStatus(nextInOrder, "proposal_draft")
      ? (findSeededStatus(statuses, "proposal_sent") ?? nextInOrder)
      : nextInOrder;
    
    if (isSeededStatus(currentStatus, "decision_received") && isSeededTicketType(ticketType, "estimate_request")) {
      const decisionField = currentStatus?.fields?.find(f => f.fieldKey === "decision_outcome");
      const decisionValue = decisionField ? fieldValues.find(fv => fv.fieldId === decisionField.id)?.value : null;

      if (decisionValue === "Denied") {
        return findSeededStatus(statuses, "closed_lost") || defaultNext;
      }
    }
    
    return defaultNext;
  };
  
  const nextStatus = getNextStatus();
  const previousStatus = rfpStage === "closed_lost" ? null
    : rfpStage === "site_visit" || rfpStage === "waiting_info" ? rfpStatus("reviewing")
    : sortedCurrentIndex > 0 ? sortedStatuses[sortedCurrentIndex - 1] : null;
  const isComplete = !!ticket.completedAt || currentStatus?.isFinal === "true";
  const canMarkRfpLost = !!currentUser?.activeCompanyId && ["admin", "office"].includes(currentUser.accessRole) &&
    !isComplete && !!currentStatus && !!rfpOnboarding && currentStatus.displayOrder < rfpOnboarding.displayOrder &&
    rfpStage !== "closed_lost" && rfpStage !== "closed_won" && rfpLost?.isFinal === "true" && !!rfpLossReasons?.length;
  const waitingInfoStatus = rfpStage === "reviewing" ? rfpStatus("waiting_info") : undefined;
  const skipSiteWalkStatus = rfpStage === "reviewing" || rfpStage === "waiting_info" ? rfpStatus("proposal_draft") : undefined;
  
  // Preserve the existing delegate option when seeded scheduling/type labels are renamed.
  const isAtReadyToSchedule = isSeededStatus(currentStatus, "ready_to_schedule")
    && (isSeededTicketType(ticketType, "estimate_request") || isSeededTicketType(ticketType, "project"));
  const isDelegated = !!ticket.delegatedById;
  const isTaskOrProject = isTask || isSeededTicketType(ticketType, "project");
  const isEstimateRequest = isSeededTicketType(ticketType, "estimate_request");
  const estimateClosedLostStatus = isEstimateRequest ? findSeededStatus(statuses, "closed_lost") : undefined;
  const estimateLossReasons = estimateClosedLostStatus?.fields?.find(f => f.fieldKey === "loss_reason")?.options ?? null;
  const canCloseEstimateLost = isEstimateRequest && !isComplete && !!estimateClosedLostStatus && !!currentUser &&
    ["admin", "office"].includes(currentUser.accessRole ?? "");
  const nextIsEstimateOwned = isEstimateRequest && isEstimateOwnedStatus(nextStatus);
  const lockedEstimateStatusIds = isEstimateRequest
    ? new Set(
      statuses
        .filter(s => isEstimateOwnedStatus(s) && !isSeededStatus(s, "closed_lost"))
        .map(s => s.id),
    )
    : undefined;
  const showLegacyEstimateBadge = linkedEstimateQuery.isSuccess && isLegacyEstimateRequest(ticket, ticketType, !!linkedEstimate);
  const estimateQuotedReadOnly = isEstimateRequest ? {
    estimateId: linkedEstimate?.id ?? null,
    estimateNumber: linkedEstimate?.estimateNumber ?? null,
    totalCents: linkedEstimate?.totalCents ?? null,
  } : null;
  const handleEstimateGuardAction = async () => {
    if (linkedEstimate) {
      setLocation(projectCenterOriginForChildren ? projectCenterEstimateHref(linkedEstimate.id, projectCenterOriginForChildren) : builderPath(linkedEstimate.id));
      return;
    }
    if (!ticket.customerId || !currentUser?.activeCompanyId || creatingEstimateFromGuard) return;
    setCreatingEstimateFromGuard(true);
    try {
      const created = await sendEstimate("POST", "/api/estimates", currentUser.activeCompanyId, {
        ticketId: ticket.id,
        customerId: ticket.customerId,
        title: ticket.title,
      });
      await editQueryClient.invalidateQueries({ queryKey: ["/api/estimates"] });
      void editQueryClient.invalidateQueries({ queryKey: ["/api/estimates/board"] });
      setLocation(projectCenterOriginForChildren ? projectCenterEstimateHref(created.id, projectCenterOriginForChildren) : builderPath(created.id));
    } catch (error) {
      const match = error instanceof Error ? error.message.match(/^409: ([\s\S]*)$/) : null;
      if (match) {
        try {
          const existingId = JSON.parse(match[1]).existingEstimateId;
          if (typeof existingId === "string" && existingId) {
            setLocation(projectCenterOriginForChildren ? projectCenterEstimateHref(existingId, projectCenterOriginForChildren) : builderPath(existingId));
            return;
          }
        } catch { /* ignore */ }
      }
      toast({ title: t("estimateTicket.actionFailed"), variant: "destructive" });
    } finally {
      setCreatingEstimateFromGuard(false);
    }
  };
  const estimateGuardMessageFor = (status: typeof currentStatus) => {
    if (isSeededStatus(status, "ready_to_schedule")) return t("ticketDetail.estimateGuard.acceptToMove");
    if (isSeededStatus(status, "decision_received")) return t("ticketDetail.estimateGuard.recordDecisionInEstimate");
    return t("ticketDetail.estimateGuard.sendToMove");
  };
  const handleConfirmEstimateLost = ({ lossReason, lossNotes }: { lossReason: string; lossNotes: string }) => {
    if (!estimateClosedLostStatus) return;
    setEstimateLostError(null);
    const combinedNote = lossNotes ? `${lossReason} — ${lossNotes}` : lossReason;
    const lostFields = estimateClosedLostStatus.fields ?? [];
    const lossFieldValues: { fieldId: string; value: string }[] = [];
    const reasonField = lostFields.find(f => f.fieldKey === "loss_reason");
    if (reasonField && (!reasonField.options?.length || reasonField.options.includes(lossReason))) {
      lossFieldValues.push({ fieldId: reasonField.id, value: lossReason });
    }
    const notesField = lostFields.find(f => f.fieldKey === "loss_notes");
    if (notesField && (lossNotes || !reasonField)) {
      lossFieldValues.push({ fieldId: notesField.id, value: lossNotes || lossReason });
    }
    updateStatusMutation.mutate({
      statusId: estimateClosedLostStatus.id,
      lossReason: combinedNote,
      notes: combinedNote,
      fieldValues: lossFieldValues.length > 0 ? lossFieldValues : undefined,
    }, {
      onError: (err: Error) => {
        setEstimateLostError(extractApiErrorMessage(err) ?? err.message);
      },
    });
  };
  const isAssignee = !!currentUser?.id && ticket.assignedToId === currentUser.id;
  const canRespondNew = isSeededStatus(currentStatus, "new") && isTaskOrProject && (isAssignee || isAdminOrOffice);
  const scope = `${currentUser?.activeCompanyId}:${ticket.id}:${currentUser?.id}`;
  const scheduled = statuses.find(status => status.statusKey === "scheduled");
  const gated = !!scheduled && ["task", "project", "estimate_request"].some(key => key === ticketType?.typeKey);
  const ladder = [...statuses].sort((a, b) => a.displayOrder - b.displayOrder || a.id.localeCompare(b.id));
  const scheduledIndex = ladder.findIndex(s => s.id === scheduled?.id);
  const skipDestination = scheduledIndex >= 0 ? ladder[scheduledIndex + 1] : undefined;
  const atGate = currentStatus?.statusKey === "new" || currentStatus?.statusKey === "ready_to_schedule";
  const hasOpenStop = canViewVisits
    ? (visitGuard?.state === "ready" ? visitGuard.hasOpen : undefined)
    : (!detailsFetching && !detailsError ? details.hasOpenScheduleStop : undefined);
  const canSkipScheduling = gated && !isComplete && atGate && !!skipDestination && hasOpenStop === false && (
    isAssignee || ["admin", "office", "field_manager"].includes(currentUser?.accessRole ?? "")
  );
  const schedulingFooter = gated && (currentStatus?.statusKey === "ready_to_schedule"
    || (isTaskOrProject && currentStatus?.statusKey === "new"));
  const gateFor = (target: typeof currentStatus) => {
    if (!gated || !scheduled || !target || target.id === currentStatus?.id) return null;
    if (isEstimateRequest && isSeededStatus(target, "closed_lost")) return null;
    if (target.id === scheduled.id && hasOpenStop !== true) return "place";
    if (atGate && ladder.findIndex(s => s.id === target.id) > scheduledIndex) return "skip";
    return null;
  };
  const nextGate = gateFor(nextStatus);
  const property = customer?.name;
  const skipButton = () => <Button size="sm" variant="outline" onClick={() => setSkipScope(scope)} data-testid="button-skip-scheduling">
    {t("scheduling.ticket.skip", "Skip scheduling…")}
  </Button>;
  const gateHint = (kind: "place" | "skip") => <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
    {kind === "place" ? t("scheduling.ticket.placeHint", "Use Add to next stop or Pick a crew and day.")
      : t("scheduling.ticket.skipHint", "Use Skip scheduling to move past Scheduled without a stop.")}
    {kind === "skip" && canSkipScheduling && !schedulingFooter && skipButton()}
  </div>;
  const canSetFollowUp = (isSeededStatus(currentStatus, "ready_to_schedule") || isSeededStatus(currentStatus, "scheduled"))
    && (isAssignee || isAdminOrOffice);
  const scheduleByEligible = isSeededStatus(currentStatus, "new") || isSeededStatus(currentStatus, "ready_to_schedule");
  const showScheduleBy = isTaskOrProject || (isEstimateRequest && !!ticket.scheduleBy);
  // Missing/unknown creator is safe: the panel falls back to generic wording.
  const creatorName = ticket.createdById
    ? (details.createdByUser?.name ?? teamMembers.find((m) => m.id === ticket.createdById)?.name ?? null)
    : null;
  
  // Check if ticket is waiting for a linked invoice to complete (hide advance button)
  const isAwaitingInvoiceCompletion = (() => {
    if (!linkedTickets?.length) return false;
    const linkedInvoice = linkedTickets.find(
      lt => lt.link.linkType === "invoice_for" && lt.relationship === "target" && lt.ticket
    );
    if (!linkedInvoice) return false;
    const invoiceComplete = linkedInvoice.currentStatus?.isFinal === "true";
    // Stable identity for every type; either legacy label only for unkeyed rows.
    const isAtBillingStatus = isSeededStatus(currentStatus, "ready_for_billing");
    return isAtBillingStatus && !invoiceComplete;
  })();

  const fieldsOnEntry = (target: typeof currentStatus) =>
    isRfp && target?.statusKey === "onboarding" ? [] : target?.fields ?? [];

  const openStatusDialog = (target: NonNullable<typeof currentStatus>, fixedNote = "") => {
    const existingValues: Record<string, string> = {};
    const fields = [...(currentStatus?.fields ?? []), ...fieldsOnEntry(target)];
    for (const field of fields) {
      const val = getFieldValue(field.id);
      if (!val) continue;
      if (field.fieldType === "date") {
        const parsed = parseFlexibleCalendarDate(val);
        if (parsed) existingValues[field.id] = parsed;
      } else {
        existingValues[field.id] = val;
      }
    }
    setFieldInputs(existingValues);
    setPendingStatusId(target.id);
    setFixedStatusNote(fixedNote);
    if (isRfp) setStatusNotes(fixedNote);
    setShowStatusDialog(true);
  };

  const handleAdvanceStatus = () => {
    if (!nextStatus || gateFor(nextStatus) ||
      (isRfp && editQueryClient.isMutating({ mutationKey: rfpFieldSaveKey, exact: true }))) return;

    // Check if current status has unfilled required fields
    const currentStatusFields = currentStatus?.fields || [];
    const missingCurrentFields = currentStatusFields.filter(field => {
      if (field.isRequired === "true") {
        const fieldVal = getFieldValue(field.id);
        return !fieldVal || fieldVal.trim() === "";
      }
      return false;
    });
    
    const nextStatusFields = fieldsOnEntry(nextStatus);
    
    // If we have unfilled current status fields OR next status has fields, show the dialog
    if (missingCurrentFields.length > 0 || nextStatusFields.length > 0) {
      openStatusDialog(nextStatus);
    } else {
      updateStatusMutation.mutate({ 
        statusId: nextStatus.id,
      });
    }
  };

  const handleStepBack = () => {
    if (!previousStatus) return;
    if (gateFor(previousStatus)) {
      toast({ title: t("scheduling.ticket.placeHint", "Use Add to next stop or Pick a crew and day.") });
      focusVisitsCard();
      return;
    }
    setStepBackInvoiceWarning(null);
    setShowStepBackDialog(true);
  };

  const handleConfirmStepBack = (forceDeleteInvoice?: boolean) => {
    if (!previousStatus || gateFor(previousStatus)) return;
    updateStatusMutation.mutate({
      statusId: previousStatus.id,
      notes: stepBackNotes || `Stepped back to ${previousStatus.name}`,
      confirmDeleteInvoice: forceDeleteInvoice || false,
    }, {
      onSuccess: () => {
        setShowStepBackDialog(false);
        setStepBackNotes("");
        setStepBackInvoiceWarning(null);
      },
    });
  };

  const handleConfirmStatusChange = async () => {
    if (!pendingStatusId) return;

    const pendingTargetStatus = statuses.find(s => s.id === pendingStatusId);
    if (gateFor(pendingTargetStatus)) return;

    // Validate CURRENT status required fields first
    const currentStatusFields = currentStatus?.fields || [];
    for (const field of currentStatusFields) {
      if (field.isRequired === "true" && !fieldInputs[field.id]?.trim()) {
        toast({ title: `Please fill in ${field.fieldLabel}`, variant: "destructive" });
        return;
      }
    }
    
    // Estimate Request decisions can branch based on the dialog inputs.
    let actualTargetStatusId = pendingStatusId;
    // Handle Estimate Request decision branching
    if (isSeededStatus(currentStatus, "decision_received") && isSeededTicketType(ticketType, "estimate_request")) {
      const decisionField = currentStatusFields.find(f => f.fieldKey === "decision_outcome");
      const decisionValue = decisionField ? fieldInputs[decisionField.id] : null;
      
      if (decisionValue === "Denied") {
        // Go to Closed - Lost
        const lostStatus = findSeededStatus(statuses, "closed_lost");
        if (lostStatus) actualTargetStatusId = lostStatus.id;
      }
      // Approved continues to natural next step (Work Completed)
    }
    
    // Validate target status required fields (only if not branching to a different status)
    const targetStatus = statuses.find(s => s.id === actualTargetStatusId);
    if (actualTargetStatusId === pendingStatusId) {
      const nextRequiredFields = fieldsOnEntry(targetStatus).filter(f => f.isRequired === "true");
      for (const field of nextRequiredFields) {
        if (!fieldInputs[field.id]?.trim()) {
          toast({ title: `Please fill in ${field.fieldLabel}`, variant: "destructive" });
          return;
        }
      }
    }

    // All non-RFP step fields are sent atomically with the status change in a single PATCH request.
    if (isRfp) {
      try {
        for (const [fieldId, value] of Object.entries(fieldInputs)) {
          if (value && value !== getFieldValue(fieldId)) {
            await saveFieldValueMutation.mutateAsync({ fieldId, value });
          }
        }
      } catch (error) {
        toast({ title: t("tickets.unexpectedError"), description: extractApiErrorMessage(error), variant: "destructive" });
        return;
      }

      updateStatusMutation.mutate({
        statusId: actualTargetStatusId,
        notes: fixedStatusNote || statusNotes,
      });
      return;
    }

    const batchFieldValues: { fieldId: string; value: string }[] = [];
    for (const [fieldId, value] of Object.entries(fieldInputs)) {
      if (!value) continue;
      if (value !== getFieldValue(fieldId)) {
        batchFieldValues.push({ fieldId, value });
      }
    }

    updateStatusMutation.mutate({
      statusId: actualTargetStatusId,
      notes: fixedStatusNote || statusNotes,
      fieldValues: batchFieldValues.length > 0 ? batchFieldValues : undefined,
    });
  };

  const getFieldValue = (fieldId: string) => {
    return fieldValues.find(fv => fv.fieldId === fieldId)?.value || "";
  };

  // Open edit dialog and populate form with current values
  const handleOpenEdit = () => {
    if (!details) return;
    const { ticket } = details;
    const original: typeof editForm = {
      customerId: ticket.customerId ?? null,
      assignedToId: ticket.assignedToId ?? null,
      ticketTypeId: ticket.ticketTypeId ?? ticketType.id,
      workType: ticket.workType === "extra_work" ? "extra_work" : "contract",
      title: ticket.title || "",
      description: ticket.description || "",
      priority: ticket.priority || "normal",
      dueDate: ticket.dueDate ? new Date(ticket.dueDate) : undefined,
      workCompletedDate: ticket.workCompletedDate ? new Date(ticket.workCompletedDate) : undefined,
      invoiceCategory: ticket.invoiceCategory as "general_maintenance" | "snow" | null,
      crewId: ticket.crewId ?? null,
      routeOrder:
        ticket.routeOrder === null || ticket.routeOrder === undefined
          ? ""
          : String(ticket.routeOrder),
      locationLabel: ticket.locationLabel ?? "",
      locationDescription: ticket.locationDescription ?? "",
      locationLat: ticket.locationLat ?? null,
      locationLng: ticket.locationLng ?? null,
      quotedPrice: centsToInput(ticket.quotedPriceCents ?? null),
    };
    editOriginal.current = original;
    setEditForm(original);
    setEditCustomer(canViewCustomer ? customer ?? null : null);
    setEditError(null);
    setShowEditDialog(true);
  };

  // Save ticket edits
  const handleSaveEdit = async () => {
    const original = editOriginal.current;
    if (!original || !ticketId || !isAdminOrOffice || editTicketMutation.isPending) return;
    setEditError(null);
    const day = (value?: Date) => value ? format(value, "yyyy-MM-dd") : null;
    const midday = (value?: Date) => value ? new Date(value.getFullYear(), value.getMonth(), value.getDate(), 12) : null;
    const updates: TicketEditUpdate = {};
    let conversion: ChangeTicketTypeBody | undefined;
    if (editForm.ticketTypeId !== original.ticketTypeId) {
      if (typeEditReason) { setEditError(editReason(typeEditReason)); return; }
      conversion = { ticketTypeId: editForm.ticketTypeId, ...(editIsTask ? { workType: editForm.workType } : {}) };
    } else if (editIsTask && editForm.workType !== original.workType) {
      updates.workType = editForm.workType;
    }
    if (editForm.customerId && editForm.customerId !== original.customerId) {
      if (customerEditReason) { setEditError(editReason(customerEditReason)); return; }
      updates.customerId = editForm.customerId;
    }
    if (canReassign && editForm.assignedToId !== original.assignedToId) updates.assignedToId = editForm.assignedToId;
    if (editForm.title !== original.title) updates.title = editForm.title;
    if (editForm.description !== original.description) updates.description = editForm.description || null;
    if (editForm.priority !== original.priority) updates.priority = editForm.priority;
    if (editForm.invoiceCategory !== original.invoiceCategory) updates.invoiceCategory = editForm.invoiceCategory;
    if (day(editForm.workCompletedDate) !== day(original.workCompletedDate)) updates.workCompletedDate = midday(editForm.workCompletedDate);
    for (const key of ["locationLabel", "locationDescription"] as const) {
      if (editForm[key] !== original[key]) updates[key] = editForm[key].trim() || null;
    }
    for (const key of ["locationLat", "locationLng"] as const) {
      if (editForm[key] !== original[key]) updates[key] = editForm[key];
    }
    if (!isEstimateRequest && editForm.quotedPrice.trim() !== original.quotedPrice) {
      const cents = dollarsToCents(editForm.quotedPrice);
      if (cents === undefined) { setEditError(t("invoiceCenter.ic8.quoteInvalid")); return; }
      updates.quotedPriceCents = cents;
    }
    const routeChanged = editForm.routeOrder.trim() !== original.routeOrder;
    const dueChanged = day(editForm.dueDate) !== day(original.dueDate);
    const crewChanged = editForm.crewId !== original.crewId;
    if (routeChanged) updates.routeOrder = editForm.routeOrder.trim() === "" ? null : Number.parseInt(editForm.routeOrder, 10);
    if (dueChanged) updates.dueDate = midday(editForm.dueDate);
    if (crewChanged) updates.crewId = editForm.crewId;
    if (!conversion && !Object.keys(updates).length) { setShowEditDialog(false); return; }
    editTicketMutation.mutate({ updates, conversion, original,
      target: { id: ticketId, companyId: editCompanyId, oldCustomerId: original.customerId },
      checkScheduling: scheduledCapable && (routeChanged || dueChanged || crewChanged),
    });
  };

  const handleBackToProjectCenter = () => {
    const origin = ticketId ? consumeTicketOrigin(ticketId) : null;
    if (origin && origin.url === projectCenterBackHref) {
      sessionStorage.setItem(RETURN_SCROLL_KEY, String(origin.scrollTop));
    }
    setLocation(projectCenterBackHref);
  };

  return wrapShell(
    <div className="space-y-4 pb-24" data-project-center={isProjectCenterRoute ? "true" : undefined}>
      {acceptedTicketEstimate && (
        <ProjectStepBand
          estimateId={acceptedTicketEstimate.id}
          title={ticket.title}
          customerName={customer?.name}
          managerName={assignedUser ? teamMembers.find((m) => m.id === assignedUser.id)?.name ?? assignedUser.email : null}
        />
      )}
      <div
        className="rounded-xl border border-t-4 overflow-hidden -mx-1"
        style={{
          borderColor: `color-mix(in srgb, ${hue} 20%, var(--border))`,
          borderTopColor: hue,
        }}
        data-testid="header-ticket-identity"
      >
        <div className="px-3 py-3">
          <div className="flex items-center gap-2">
            {returnToRfps ? (
              <Button variant="outline" data-testid="button-back-rfps" onClick={() => setLocation("/dashboard/bids")}>
                {t("ticketDetail.backToRfps")}
              </Button>
            ) : returnToProjectCenter ? (
              <Button variant="outline" data-testid="button-back-project-center" onClick={handleBackToProjectCenter}>
                {projectCenterBackLabel}
              </Button>
            ) : <Button variant="ghost" size="icon" data-testid="button-back" onClick={() => window.history.back()}>
              <ArrowLeft className="w-5 h-5" />
            </Button>}
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-1 flex-wrap">
                <span
                  className="inline-flex items-center overflow-hidden rounded-md border bg-background"
                  style={{ borderColor: `color-mix(in srgb, ${hue} 38%, var(--border))` }}
                  data-testid="badge-ticket-type"
                >
                  <span
                    className="flex w-6 self-stretch items-center justify-center"
                    style={{ background: hue, color: "var(--tt-on-hue)" }}
                  >
                    <TypeIcon className="h-3.5 w-3.5" />
                  </span>
                  <span
                    className="px-2.5 py-1 text-[12px] font-semibold whitespace-nowrap"
                    style={{ color: `color-mix(in srgb, ${hue} 82%, var(--foreground))` }}
                  >
                    {displayType.name}
                  </span>
                </span>
                {(() => {
                  const state = deriveStatusState(currentStatus);
                  return (
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11.5px] font-medium whitespace-nowrap ${state === "waiting" ? "border-dashed" : ""}`}
                      style={{
                        background: `color-mix(in srgb, ${STATUS_STATE_VAR[state]} 13%, var(--background))`,
                        color: `color-mix(in srgb, ${STATUS_STATE_VAR[state]} 80%, var(--foreground))`,
                        borderColor: `color-mix(in srgb, ${STATUS_STATE_VAR[state]} 28%, transparent)`,
                      }}
                      title={STATUS_STATE_LABEL[state]}
                    >
                      <span className="w-1.5 h-1.5 rounded-full" style={{ background: STATUS_STATE_VAR[state] }} />
                      {currentStatus?.name ?? "—"}
                    </span>
                  );
                })()}
                {ticket.mobileStatus === "in_progress" && (
                  <span
                    className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11.5px] font-medium whitespace-nowrap"
                    style={{
                      background: `color-mix(in srgb, ${STATUS_STATE_VAR.active} 13%, var(--background))`,
                      color: `color-mix(in srgb, ${STATUS_STATE_VAR.active} 80%, var(--foreground))`,
                      borderColor: `color-mix(in srgb, ${STATUS_STATE_VAR.active} 28%, transparent)`,
                    }}
                    data-testid="badge-on-site"
                  >
                    <span className="w-1.5 h-1.5 rounded-full" style={{ background: STATUS_STATE_VAR.active }} />
                    {t("ticketDetail.onSite")}
                  </span>
                )}
                {currentStatus && !ticket.completedAt && (
                  currentStatus.actionType === "waiting" ? (
                    <Badge
                      className="bg-amber-50 text-amber-700 border-amber-300 dark:bg-amber-950 dark:text-amber-300 dark:border-amber-700 gap-1 font-normal text-[11.5px]"
                      data-testid="badge-action-type-waiting"
                    >
                      <Clock className="w-3 h-3" />
                      Waiting{currentStatus.waitingCategory ? ` · ${
                        currentStatus.waitingCategory === "customer" ? "Customer" :
                        currentStatus.waitingCategory === "vendor" ? "Vendor" :
                        currentStatus.waitingCategory === "internal" ? "Internal" : "Other"
                      }` : ""}
                    </Badge>
                  ) : (
                    <Badge
                      className="bg-blue-50 text-blue-700 border-blue-300 dark:bg-blue-950 dark:text-blue-300 dark:border-blue-700 gap-1 font-normal text-[11.5px]"
                      data-testid="badge-action-type-needs-action"
                    >
                      <AlertCircle className="w-3 h-3" />
                      Needs Action
                    </Badge>
                  )
                )}
                {isComplete && (
                  <Badge variant="default" className="text-xs bg-green-600">
                    <Check className="w-3 h-3 mr-1" />
                    {t('statuses.completed')}
                  </Badge>
                )}
                {showLegacyEstimateBadge && (
                  <Badge
                    variant="outline"
                    className="border-amber-300 bg-amber-50 text-[11.5px] font-medium text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-300"
                    data-testid="badge-legacy-estimate-request"
                  >
                    {t("ticketDetail.legacyRequestBadge")}
                  </Badge>
                )}
              </div>
              <h1 className="text-xl md:text-2xl font-semibold tracking-tight line-clamp-2" data-testid="text-ticket-title">
                {ticket.title}
              </h1>
            </div>
            {isAdminOrOffice ? (
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("ticketEdit.title")}
                onClick={handleOpenEdit}
                data-testid="button-edit-ticket"
              >
                <Pencil className="w-5 h-5" />
              </Button>
            ) : (
              <Button variant="ghost" size="icon" aria-label={t("ticketEdit.viewFields")} onClick={handleOpenEdit}>
                <Eye className="w-5 h-5" />
              </Button>
            )}
            {canDelete && (
              <Button
                variant="ghost"
                size="icon"
                className="text-destructive hover:text-destructive hover:bg-destructive/10"
                onClick={() => setShowDeleteDialog(true)}
                data-testid="button-delete-ticket"
              >
                <Trash2 className="w-5 h-5" />
              </Button>
            )}
          </div>
        </div>
        {isRfp && <div className="border-t px-3 py-3"><RfpTicketProgress details={details} /></div>}
        <div
          className="flex flex-wrap border-t bg-muted/40"
          data-testid="strip-ticket-meta"
        >
          {([
            customer ? {
              label: t('common.customer'),
              node: (
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[12.5px] font-medium">{customer.name}</p>
                    <p className="truncate text-[11px] font-normal text-muted-foreground">
                      {[customer.street, customer.city, customer.state, customer.zip].filter(Boolean).join(", ")}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-0.5">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      data-testid="button-view-property-maps"
                      onClick={() => setShowPropertyMaps(true)}
                      title="Maps"
                      aria-label="Maps"
                    >
                      <Layers className="h-3.5 w-3.5" />
                    </Button>
                    {canViewCustomer && (
                      <Link href={`/dashboard/customers/${customer.id}`}>
                        <Button variant="ghost" size="icon" className="h-6 w-6" data-testid="button-view-customer" title="Open customer" aria-label="Open customer">
                          <ExternalLink className="h-3.5 w-3.5" />
                        </Button>
                      </Link>
                    )}
                  </div>
                </div>
              ),
            } : null,
            {
              label: t('ticketDetail.assignedTo'),
              node: canReassign ? (
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <Avatar className="w-6 h-6 shrink-0">
                    <AvatarFallback className="text-xs">
                      <User className="w-3 h-3" />
                    </AvatarFallback>
                  </Avatar>
                  <Select
                    value={ticket.assignedToId || "unassigned"}
                    onValueChange={(value) => {
                      reassignMutation.mutate(value === "unassigned" ? null : value);
                    }}
                    disabled={reassignMutation.isPending}
                  >
                    <SelectTrigger className="h-7 w-full max-w-[190px] text-[12.5px]" data-testid="select-reassign-ticket">
                      <SelectValue placeholder="Select assignee..." />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unassigned">{t('common.unassigned')}</SelectItem>
                      {teamMembers.map((member) => (
                        <SelectItem key={member.id} value={member.id}>
                          {member.name} ({member.role})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {reassignMutation.isPending && (
                    <Loader2 className="w-4 h-4 shrink-0 animate-spin text-muted-foreground" />
                  )}
                </div>
              ) : (
                <div className="flex min-w-0 items-center gap-2">
                  <Avatar className="w-6 h-6 shrink-0">
                    <AvatarFallback className="text-xs">
                      <User className="w-3 h-3" />
                    </AvatarFallback>
                  </Avatar>
                  <span className="block truncate font-medium">{assignedUser?.email || t('common.unassigned')}</span>
                </div>
              ),
            },
            { label: t('common.priority'), value: priority.label, dot: priority.color },
            !isTask && ticket.workType && WORK_TYPE_CATALOG[ticket.workType as WorkType]
              ? { label: t('tickets.workType'), value: WORK_TYPE_CATALOG[ticket.workType as WorkType].billingLabel }
              : null,
            showScheduleBy
              ? {
                  label: t('tickets.scheduleBy'),
                  value: "",
                  node: (
                    <ScheduleByFact
                      ticketId={ticket.id}
                      customerId={ticket.customerId}
                      scheduleBy={(ticket.scheduleBy as string | null) ?? null}
                      overdueEligible={scheduleByEligible}
                      canEdit={!!isAdminOrOffice}
                    />
                  ),
                }
              : null,
            { label: t('ticketDetail.dueDate'), value: ticket.dueDate ? format(new Date(ticket.dueDate), "MMM d, yyyy") : t('common.none') },
            ticket.estimateNumber && !linkedEstimate
              ? { label: t("ticketDetail.legacyEstimateNumber"), value: ticket.estimateNumber }
              : null,
            ticket.workCompletedDate
              ? { label: t('ticketDetail.workCompletedDate'), value: format(new Date(ticket.workCompletedDate), "MMM d, yyyy") }
              : null,
            {
              label: t('ticketDetail.createdAt', { defaultValue: "Created" }),
              value: format(new Date(ticket.createdAt), "MMM d, yyyy"),
              sub: creatorName ? `by ${creatorName}` : undefined,
            },
          ] as (MetaCell | null)[])
            .filter((cell): cell is NonNullable<typeof cell> => cell !== null)
            .map((cell, index) => (
              <div
                key={cell.label}
                className={`min-w-0 flex-auto px-4 py-2 ${index === 0 ? "" : "border-l"}`}
              >
                <p className="text-[10px] font-bold uppercase tracking-[0.07em] text-muted-foreground">
                  {cell.label}
                </p>
                <div className={`flex items-center gap-1.5 text-[12.5px] font-medium ${cell.node ? "min-w-0" : "truncate"}`}>
                  {cell.dot && <span className={`h-2 w-2 shrink-0 rounded-full ${cell.dot}`} />}
                  {cell.node ?? cell.value}
                </div>
                {cell.sub && (
                  <p className="truncate text-[11px] font-normal text-muted-foreground">{cell.sub}</p>
                )}
              </div>
            ))}
          {isTask && (
            <div className="min-w-0 flex-auto border-l px-4 py-2" data-testid="control-task-billing">
              <p className="text-[10px] font-bold uppercase tracking-[0.07em] text-muted-foreground">
                {t('ticketDetail.billing', 'Billing')}
              </p>
              <div className="mt-1 flex items-center gap-2">
                <TaskBillingBadge billingBehavior={ticket.billingBehavior} />
                <div role="group" aria-label={t('ticketDetail.billing', 'Billing')} className="inline-flex rounded-md border">
                  {[false, true].map(billable => (
                    <Button
                      key={String(billable)}
                      size="sm"
                      variant={(ticket.billingBehavior === "invoice_required") === billable ? "secondary" : "ghost"}
                      aria-pressed={(ticket.billingBehavior === "invoice_required") === billable}
                      disabled={!canEdit || billingLocked || updateBillingMutation.isPending || updateStatusMutation.isPending}
                      onClick={() => updateBillingMutation.mutate(billable)}
                      data-testid={`button-billing-${billable ? "billable" : "contract"}`}
                    >
                      {billable ? t('workTypes.extra_work', 'Billable') : t('workTypes.contract', 'Contract')}
                    </Button>
                  ))}
                </div>
              </div>
              {billingLocked && <p className="mt-1 text-xs text-muted-foreground">{t('ticketDetail.billingLocked', 'Locked once the job reaches billing.')}</p>}
            </div>
          )}
        </div>
      </div>

      {isDelegated && delegatedByUser && (
        <div
          className="flex items-center gap-2 rounded-md bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 px-3 py-2"
          data-testid="delegation-indicator"
        >
          <CornerDownLeft className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
          <div className="min-w-0">
            <span className="block truncate text-sm font-medium text-amber-700 dark:text-amber-300">{delegatedByUser.email}</span>
            <p className="text-xs text-amber-600 dark:text-amber-400">{t('ticketDetail.delegateTicket')}</p>
          </div>
        </div>
      )}

      <TicketSchedulingPanel
        key={scope}
        companyId={currentUser?.activeCompanyId}
        ticketId={ticket.id}
        customerId={ticket.customerId}
        canRespond={!!canRespondNew}
        canWait={!!canSetFollowUp}
        followUpDate={(ticket.followUpDate as string | null) ?? null}
        followUpNote={(ticket.followUpNote as string | null) ?? null}
        creatorName={creatorName}
        scheduledStatusId={statuses.find(s => isSeededStatus(s, "scheduled"))?.id}
        onSentBack={!isAdminOrOffice && ticket.createdById !== currentUser?.id
          ? () => setLocation("/dashboard/my-tickets") : undefined}
        onLogCompletedWork={canRecordWork && isSeededStatus(currentStatus, "new") && isTaskOrProject
          ? () => setRecordWorkMode("log_completed") : undefined}
      />

      {(() => {
        const child = linkedTickets.find(
          lt => lt.link.linkType === "invoice_for" && lt.relationship === "target" && lt.ticket
        );
        const parent = linkedTickets.find(
          lt => lt.link.linkType === "invoice_for" && lt.relationship === "source" && lt.ticket
        );
        if (!child && !parent) return null;

        // Always render in real order: originating work → invoice.
        const nodes = parent
          ? [{ ...parent, isCurrent: false, stage: "Originating work" },
             { ticket, ticketType, currentStatus, isCurrent: true, stage: "Billing stage" }]
          : [{ ticket, ticketType, currentStatus, isCurrent: true, stage: "Originating work" },
             { ...child!, isCurrent: false, stage: "Billing stage" }];

        return (
          <div
            className="flex flex-col rounded-t-xl border border-b-0"
            style={{ borderColor: `color-mix(in srgb, ${hue} 30%, var(--border))` }}
            data-testid="bar-work-thread"
          >
            <div className="flex items-stretch overflow-x-auto p-1.5">
              <div className="flex items-center px-2 text-[10px] font-semibold tracking-[0.12em] text-muted-foreground whitespace-nowrap">
                WORK THREAD
              </div>
              {nodes.map((node, index) => {
                const nodeTypeIconKey = (Object.keys(TYPE_ICON) as Array<keyof typeof TYPE_ICON>)
                  .find(key => isSeededTicketType(node.ticketType, key));
                const NodeTypeIcon = nodeTypeIconKey ? TYPE_ICON[nodeTypeIconKey] : ClipboardList;
                const nodeContent = (
                  <div
                    className={`flex min-w-[10.5rem] items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left ${node.isCurrent ? "bg-background border-l-[3px]" : "border-transparent hover:bg-muted/60"}`}
                    style={node.isCurrent ? {
                      borderColor: `color-mix(in srgb, ${hue} 45%, var(--border))`,
                      borderLeftColor: hue,
                    } : undefined}
                  >
                    <span
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md"
                      style={{ background: hue, color: "var(--tt-on-hue)" }}
                    >
                      <NodeTypeIcon className="h-3.5 w-3.5" />
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-xs font-bold">{node.ticketType?.name ?? "Ticket"}</span>
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {node.stage} · {node.currentStatus?.name ?? "—"}
                      </span>
                    </span>
                  </div>
                );

                return (
                  <div key={node.ticket?.id ?? `${node.stage}-${index}`} className="flex items-center">
                    {index > 0 && (
                      <ChevronRight
                        className="mx-0.5 h-4 w-4 shrink-0"
                        style={{ color: `color-mix(in srgb, ${hue} 50%, var(--muted-foreground))` }}
                      />
                    )}
                    {node.isCurrent || !node.ticket ? nodeContent : (
                      <Link href={`/dashboard/tickets/${node.ticket.id}`}>{nodeContent}</Link>
                    )}
                  </div>
                );
              })}
            </div>
            {isAwaitingInvoiceCompletion && (
              <p className="px-3 pb-2 text-[11.5px] text-muted-foreground" data-testid="text-awaiting-invoice">
                Complete the linked invoice to advance this ticket to its final status.
              </p>
            )}
          </div>
        );
      })()}

      <div className="flex border-b sticky-flush bg-background z-10">
        <button
          className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors flex items-center gap-1.5 ${
            activeTab === "overview"
              ? "text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
          style={activeTab === "overview" ? { borderBottomColor: hue } : undefined}
          onClick={() => setActiveTab("overview")}
          data-testid="tab-overview"
        >
          <ClipboardList className="w-4 h-4" />
          {t('ticketDetail.tabs.overview')}
        </button>
        <button
          className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
            activeTab === "workflow"
              ? "text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
          style={activeTab === "workflow" ? { borderBottomColor: hue } : undefined}
          onClick={() => setActiveTab("workflow")}
          data-testid="tab-workflow"
        >
          {t('ticketDetail.tabs.workflow')}
        </button>
        <button
          className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors flex items-center gap-1.5 ${
            activeTab === "comments"
              ? "text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
          style={activeTab === "comments" ? { borderBottomColor: hue } : undefined}
          onClick={() => setActiveTab("comments")}
          data-testid="tab-comments"
        >
          <MessageSquare className="w-4 h-4" />
          Conversation <span className="text-xs">({comments.length})</span>
        </button>
        <button
          className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors flex items-center gap-1.5 ${
            activeTab === "history"
              ? "text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
          style={activeTab === "history" ? { borderBottomColor: hue } : undefined}
          onClick={() => setActiveTab("history")}
          data-testid="tab-history"
        >
          <History className="w-4 h-4" />
        </button>
        {isAdminOrOffice && (
          <button
            className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === "emails"
                ? "text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
            style={activeTab === "emails" ? { borderBottomColor: hue } : undefined}
            onClick={() => setActiveTab("emails")}
            data-testid="tab-emails"
          >
            <Mail className="w-4 h-4" />
            {emailLogs.length > 0 && <span className="text-xs">({emailLogs.length})</span>}
          </button>
        )}
      </div>

      {activeTab === "overview" && (
        <div className="space-y-4">
          {!!currentUser && canViewBilling(currentUser) && invoiceCenter.enabled && isSeededTicketType(ticketType, "invoice") && currentStatus?.isFinal !== "true" && !ticket.completedAt && (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300/70 bg-amber-50/70 px-4 py-3 dark:border-amber-800/60 dark:bg-amber-950/30"
              data-testid="banner-legacy-invoice-move"
            >
              <div className="flex items-start gap-2.5 text-sm">
                <Receipt className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
                <p className="text-foreground">{t("invoiceCenter.legacyMove.banner")}</p>
              </div>
              <Button
                size="sm"
                disabled={moveLegacyInvoiceMutation.isPending}
                onClick={() => moveLegacyInvoiceMutation.mutate()}
                data-testid="button-move-to-invoice-center"
              >
                {moveLegacyInvoiceMutation.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                {moveLegacyInvoiceMutation.isPending
                  ? t("invoiceCenter.legacyMove.moving")
                  : t("invoiceCenter.legacyMove.button")}
              </Button>
            </div>
          )}
          {(() => {
            const overviewStatuses = getFilteredWorkflowStatuses(sortedStatuses, {
              isRfp,
              rfpStage,
              currentStatusId: ticket.currentStatusId,
              statusHistory,
            });
            if (overviewStatuses.length === 0) return null;
            return (
              <div className="rounded-xl border bg-card px-4 py-3" data-testid="overview-workflow-stepper">
                <TicketWorkflowStepper
                  filteredStatuses={overviewStatuses}
                  sortedStatuses={sortedStatuses}
                  currentStatusId={ticket.currentStatusId}
                  statusHistory={statusHistory}
                  hue={hue}
                  isRfp={isRfp}
                  lockedStatusIds={lockedEstimateStatusIds}
                  expanded={stepperExpanded}
                  onExpand={() => setStepperExpanded(true)}
                  onSelectStatus={(statusId) => {
                    setSelectedStatusId(statusId);
                    setActiveTab("workflow");
                  }}
                  testIdPrefix="overview-step"
                />
              </div>
            );
          })()}
          {acceptedTicketEstimate && (
            <ProjectProgressCard
              estimateId={acceptedTicketEstimate.id}
              ticketId={ticket.id}
              onBillWork={() => setAutoOpenProjectBilling("work")}
            />
          )}
          {acceptedTicketEstimate && (
            <ProjectBillingPanel
              estimateId={acceptedTicketEstimate.id}
              ticketId={ticket.id}
              autoOpenDialog={autoOpenProjectBilling}
              onOpenDialogConsumed={() => setAutoOpenProjectBilling(null)}
            />
          )}
          {livePrInvoice && (
            <TicketInvoiceGuidedCard ticketId={ticket.id} invoiceId={livePrInvoice.id} />
          )}
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1fr)_420px]">
          <div className="min-w-0 space-y-4">
          {/* Service Request Type for RFP tickets */}
          {isSeededTicketType(ticketType, "rfp_request") && (
            <Card data-testid="card-service-request">
              <CardContent className="p-4">
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground uppercase tracking-wide">{t('newTicket.serviceRequestType')}</p>
                  <p className="font-medium">
                    {fieldValues.find(fv => {
                      const field = statuses.flatMap(s => s.fields || []).find(f => f.id === fv.fieldId);
                      return field?.fieldKey === "service_request_type";
                    })?.value || "Not specified"}
                  </p>
                </div>
              </CardContent>
            </Card>
          )}

          {ticket.description && (
            <Card data-testid="card-description">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <FileText className="w-4 h-4" />
                  {t('common.description')}
                </CardTitle>
              </CardHeader>
              <CardContent className="pt-0">
                <p className="text-sm whitespace-pre-wrap">{ticket.description}</p>
              </CardContent>
            </Card>
          )}

          {fieldValues.length > 0 && (() => {
            const allFields = statuses.flatMap(s => (s.fields || []).map(f => ({ ...f, statusName: s.name, statusColor: s.color })));
            const filledFields = allFields.filter(f => {
              const val = fieldValues.find(fv => fv.fieldId === f.id);
              return val && val.value.trim() !== "";
            });
            if (filledFields.length === 0) return null;

            const statusOrder = statuses.map(s => s.name);
            const groupedByStatus: Record<string, typeof filledFields> = {};
            for (const field of filledFields) {
              if (!groupedByStatus[field.statusName]) groupedByStatus[field.statusName] = [];
              groupedByStatus[field.statusName].push(field);
            }
            const sortedGroups = Object.entries(groupedByStatus).sort(
              ([a], [b]) => statusOrder.indexOf(a) - statusOrder.indexOf(b)
            );

            const formatFieldValue = (field: typeof filledFields[0], value: string) => {
              if (field.fieldType === "currency") {
                const num = parseFloat(value);
                return isNaN(num) ? value : `$${num.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
              }
              if (field.fieldType === "date") {
                return formatTicketDateField(value);
              }
              return value;
            };

            return (
              <Card data-testid="card-collected-details">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <ClipboardList className="w-4 h-4" />
                    {t('common.details')}
                  </CardTitle>
                </CardHeader>
                <CardContent className="pt-0 space-y-3">
                  {sortedGroups.map(([statusName, fields]) => (
                    <div key={statusName}>
                      <div className="flex items-center gap-2 mb-1.5">
                        <div
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: fields[0]?.statusColor || "#6b7280" }}
                        />
                        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                          {statusName}
                        </p>
                      </div>
                      <div className="space-y-1 ml-4">
                        {fields.sort((a, b) => a.displayOrder - b.displayOrder).map((field) => {
                          const fv = fieldValues.find(v => v.fieldId === field.id);
                          if (!fv) return null;
                          const displayValue = formatFieldValue(field, fv.value);
                          const isLongText = field.fieldType === "textarea" && fv.value.length > 60;
                          return (
                            <div key={field.id} className={isLongText ? "" : "flex items-baseline justify-between gap-2"} data-testid={`field-value-${field.fieldKey}`}>
                              <span className="text-xs text-muted-foreground shrink-0">{workflowFieldLabel(field)}</span>
                              {isLongText ? (
                                <p className="text-sm whitespace-pre-wrap mt-0.5">{displayValue}</p>
                              ) : (
                                <span className="text-sm font-medium text-right">{displayValue}</span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>
            );
          })()}

          {/* Work Recorded Card (TJ2) — replaces Job Recap card and retired Work Completed custom fields */}
          {(() => {
            const workCompletedOrder = statuses.find(s => s.statusKey === "work_completed")?.displayOrder;
            const atOrPastWorkCompleted =
              workCompletedOrder != null && currentStatus != null && currentStatus.displayOrder >= workCompletedOrder;
            const hasRecordedWork = !!(
              ticketWork?.workDate ||
              ticketWork?.laborHours ||
              (ticketWork?.lines?.length ?? 0) > 0 ||
              ticket.workSummaryForCustomer ||
              ticket.internalCompletionNotes ||
              ticket.materialsUsed ||
              completionPhotoUrls.length > 0 ||
              isComplete ||
              atOrPastWorkCompleted
            );
            if (!hasRecordedWork) return null;
            return (
              <WorkRecordedCard
                workData={ticketWork}
                fallbackSummary={ticket.workSummaryForCustomer as string | null}
                fallbackInternalNotes={ticket.internalCompletionNotes as string | null}
                fallbackRecommendations={ticket.recommendations as string | null}
                fallbackMaterialsUsed={ticket.materialsUsed as string | null}
                completionPhotoUrls={completionPhotoUrls}
                canEdit={canRecordWork}
                onEdit={() => setRecordWorkMode("edit")}
              />
            );
          })()}

          <MobilePhotosNotesCard ticketId={ticketId} />

          {atRfpOnboarding && currentStatus && (
            <RfpOnboardingChecklist key={scope} fields={currentStatus.fields} getValue={getFieldValue}
              readOnly={!currentUser || currentUser.activeRole === "field" ||
                (["field_manager", "chemical_manager", "irrigation_manager"].includes(currentUser.activeRole) && !isAssignee)}
              onSave={async (fieldId, value) => { await saveFieldValueMutation.mutateAsync({ fieldId, value }); }} />
          )}

            <Card data-testid="card-recent-comments">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <MessageSquare className="w-4 h-4" />
                  Conversation
                </CardTitle>
              </CardHeader>
              <CardContent className="pt-0">
                <TicketConversation key={ticket.id} ticketId={ticket.id} comments={comments} compact onViewAll={() => setActiveTab("comments")} />
              </CardContent>
            </Card>
          </div>

          <div className="min-w-0 space-y-4">
          <TicketWorkItemsCard
            ticketId={ticket.id}
            serviceType={ticket.serviceType ?? null}
            extraRows={
              !!currentUser && canViewBilling(currentUser) && !invoiceCenter.enabled &&
              (isSeededTicketType(ticketType, "estimate_request") || isSeededTicketType(ticketType, "project")) &&
              !linkedTickets?.find(lt => lt.link.linkType === "invoice_for" && lt.relationship === "source") && (
                <button
                  type="button"
                  className="flex w-full items-center gap-2.5 border-t px-3.5 py-2.5 text-left hover:bg-muted/60"
                  onClick={() => {
                    setCreateInvoiceTitle(`Invoice: ${ticket?.title || ""}`);
                    setShowCreateInvoiceDialog(true);
                  }}
                  data-testid="button-create-invoice-ticket"
                >
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border bg-muted/50">
                    <FileText className="w-4 h-4" />
                  </span>
                  <span className="min-w-0 flex-1 text-[12.5px] font-semibold">Create Invoice Ticket</span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                </button>
              )
            }
          />

          {linkedTickets && linkedTickets.length > 0 && (
            <Card data-testid="card-linked-tickets">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Link2 className="w-4 h-4" />
                  {t('ticketDetail.linkedTickets')}
                </CardTitle>
              </CardHeader>
              <CardContent className="pt-0 space-y-2">
                {linkedTickets.map((linked) => {
                  if (!linked.ticket) return null;
                  const linkedDisplayType = resolveDisplayTicketType(linked.ticketType, linked.currentStatus?.statusKey);
                  
                  let linkLabel = "Related ticket";
                  const isSource = linked.relationship === "source";
                  
                  if (linked.link.linkType === "invoice_for") {
                    linkLabel = isSource ? "Invoice generated for this work" : "Original billable work";
                  } else if (linked.link.linkType === "project_for") {
                    linkLabel = isSource ? "Project created from this request" : "Source RFP Request";
                  }
                  
                  const isChild = (linked.link.linkType === "invoice_for" || linked.link.linkType === "project_for") && isSource;
                  
                  return (
                    <Link 
                      key={linked.link.id} 
                      href={`/dashboard/tickets/${linked.ticket.id}`}
                    >
                      <div className="flex items-center justify-between p-2 rounded-md border hover-elevate cursor-pointer" data-testid={`link-ticket-${linked.ticket.id}`}>
                        <div className="flex items-center gap-2 min-w-0">
                          <div 
                            className={`w-2 h-2 rounded-full shrink-0 ${isChild ? "ring-2 ring-primary/30" : ""}`}
                            style={{ backgroundColor: ticketHue(linkedDisplayType, linked.currentStatus?.statusKey) }}
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1">
                              {isChild && <span className="text-xs text-primary">↳</span>}
                              <p className="text-sm font-medium truncate">{linked.ticket.title}</p>
                            </div>
                            <p className="text-xs text-muted-foreground">{linkLabel}</p>
                          </div>
                        </div>
                        <Badge 
                          variant="outline" 
                          style={{ 
                            borderColor: linked.currentStatus?.color || undefined, 
                            color: linked.currentStatus?.color || undefined 
                          }}
                        >
                          {linked.currentStatus?.name || "Unknown"}
                        </Badge>
                      </div>
                    </Link>
                  );
                })}
              </CardContent>
            </Card>
          )}

          {customer && contract && (
            <Card>
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground mb-1">{t('common.contract')}</p>
                {canViewCustomer ? (
                  <Link href={`/dashboard/customers/${customer.id}`}>
                    <Badge variant="secondary" className="hover-elevate cursor-pointer">
                      {contract.serviceType?.replace(/_/g, " ") || "Contract"}
                    </Badge>
                  </Link>
                ) : (
                  <Badge variant="secondary">
                    {contract.serviceType?.replace(/_/g, " ") || "Contract"}
                  </Badge>
                )}
              </CardContent>
            </Card>
          )}

          {ticketType?.typeKey === "rfp_request" && <RfpContracts ticketId={ticket.id} statuses={statuses} statusId={ticket.currentStatusId} />}
          <TicketEstimatePanel
            ticket={ticket}
            ticketType={ticketType}
            statuses={statuses}
            projectCenterOrigin={projectCenterOriginForChildren}
          />
          {!livePrInvoice && (
            <TicketInvoicingCard ticket={ticket} editable={!!isAdminOrOffice}
              estimateReadOnly={estimateQuotedReadOnly}
              waitingForDraft={(isSeededStatus(currentStatus, "ready_for_billing") || currentStatus?.statusKey === "invoicing"
                || (!currentStatus?.statusKey && currentStatus?.name === "Invoicing"))
                && !linkedTickets.some(l => l.link.linkType === "invoice_for" && l.relationship === "source")}
              quoteEligible={!isEstimateRequest && (isSeededTicketType(ticketType, "task") || (ticketType?.requiresInvoicing !== "false" &&
                (ticketType?.requiresInvoicing === "true" || isSeededTicketType(ticketType, "project"))))} />
          )}

          {showProposals && (() => {
            if (proposalsLoading) return <div className="h-9 animate-pulse rounded-md bg-muted" />;
            if (proposalsError) return <p role="alert" className="text-sm text-muted-foreground">{t("proposals.history.loadError")}</p>;
            if (linkedProposals.length === 0) return null;

            return (
              <div className="flex flex-col gap-2">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                  {t("proposals.history.title")}
                </p>
                {linkedProposals.map((proposal) => {
                  const statusBadge = (() => {
                    if (proposal.status === "finalized") {
                      return <Badge variant="outline" className="text-green-600 dark:text-green-400 border-green-500/50" data-testid={`badge-proposal-status-${proposal.id}`}>{t("statuses.finalized")}</Badge>;
                    }
                    if (proposal.status === "published") {
                      return <Badge data-testid={`badge-proposal-status-${proposal.id}`}>{t("statuses.published")}</Badge>;
                    }
                    return <Badge variant="secondary" data-testid={`badge-proposal-status-${proposal.id}`}>{t("statuses.draft")}</Badge>;
                  })();

                  return (
                    <Card key={proposal.id} data-testid={`card-linked-proposal-${proposal.id}`}>
                      <CardContent className="p-3">
                        <div className="flex items-start justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-2 min-w-0">
                            <FileText className="w-4 h-4 shrink-0 text-muted-foreground" />
                            <div className="min-w-0">
                              {proposal.proposalNumber && (
                                <p className="text-xs font-mono text-muted-foreground" data-testid={`text-proposal-number-${proposal.id}`}>{proposal.proposalNumber}</p>
                              )}
                              <span className="block text-sm font-medium truncate">{proposal.title}</span>
                            </div>
                          </div>
                          {statusBadge}
                        </div>
                        <div className="mt-2">
                          <Button
                            variant="outline"
                            size="sm"
                            className="gap-2 w-full justify-start"
                            onClick={() => {
                              const p = new URLSearchParams({
                                ticketId: ticketId ?? "",
                                ticketTitle: details?.ticket?.title ?? "",
                              });
                              setLocation(`/dashboard/tools/proposals/${proposal.id}?${p.toString()}`);
                            }}
                            data-testid={`button-view-proposal-${proposal.id}`}
                          >
                            {t('common.view')}
                            <ExternalLink className="w-3 h-3 ml-auto opacity-50" />
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            );
          })()}

          {(() => {
            const ticket = details?.ticket;
            const role = currentUser?.accessRole ?? "";
            const canWriteCw = role === "admin" || role === "office" || role === "field_manager"
              || role === "crew_supervisor" || role === "landscape_supervisor";
            const params = new URLSearchParams({
              ticketId: ticketId ?? "",
              ticketTitle: ticket?.title ?? "",
              ...(ticket?.customerId ? { customerId: ticket.customerId } : {}),
            });
            const cwMakerUrl = `/dashboard/tools/crew-worksheets?${params.toString()}`;
            if (linkedCrewWorksheets.length === 0) return null;
            return (
              <div className="flex flex-col gap-2">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                  {t('crewWorksheets.title')}
                </p>
                {linkedCrewWorksheets.map((cw) => (
                  <Card key={cw.id} data-testid={`card-linked-crew-worksheet-${cw.id}`}>
                    <CardContent className="p-3">
                      <div className="flex items-start justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 min-w-0">
                          <FileText className="w-4 h-4 shrink-0 text-muted-foreground" />
                          <div className="min-w-0">
                            <p className="text-xs font-mono text-muted-foreground">{cw.worksheetNumber}</p>
                            <span className="block text-sm font-medium truncate">{cw.title}</span>
                          </div>
                        </div>
                        {cw.status === "finalized" ? (
                          <Badge variant="outline" className="text-green-600 dark:text-green-400 border-green-500/50">{t("statuses.finalized")}</Badge>
                        ) : (
                          <Badge variant="secondary">{t("statuses.draft")}</Badge>
                        )}
                      </div>
                      <div className="mt-2">
                        <Button
                          variant="outline"
                          size="sm"
                          className="gap-2 w-full justify-start"
                          onClick={() => setLocation(`/dashboard/tools/crew-worksheets/${cw.id}`)}
                          data-testid={`button-view-crew-worksheet-${cw.id}`}
                        >
                          {t('common.view')}
                          <ExternalLink className="w-3 h-3 ml-auto opacity-50" />
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                ))}
                {canWriteCw && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="gap-2 w-full justify-start text-muted-foreground"
                    onClick={() => setLocation(cwMakerUrl)}
                    data-testid="button-open-crew-worksheet-maker"
                  >
                    <Plus className="w-4 h-4" />
                    {t('crewWorksheets.openMaker')}
                  </Button>
                )}
              </div>
            );
          })()}

          {isSeededTicketType(ticketType, "invoice") && rateSheet && ticket?.invoiceCategory && (
            <Card data-testid="card-rate-sheet">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <FileText className="w-4 h-4" />
                  {ticket.invoiceCategory === "snow" ? "Snow & Ice Rates" : "Maintenance Rates"}
                </CardTitle>
              </CardHeader>
              <CardContent className="pt-0">
                <div className="text-sm space-y-2 bg-muted/30 p-3 rounded-md">
                  {ticket.invoiceCategory === "snow" ? (
                    <>
                      {rateSheet.handShovelLabor !== null && (
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Hand Shovel:</span>
                          <span className="font-medium">${(rateSheet.handShovelLabor / 100).toFixed(2)}/hr</span>
                        </div>
                      )}
                      {rateSheet.plowTruck !== null && (
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Plow Truck:</span>
                          <span className="font-medium">${(rateSheet.plowTruck / 100).toFixed(2)}/hr</span>
                        </div>
                      )}
                      {rateSheet.atv !== null && (
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">ATV:</span>
                          <span className="font-medium">${(rateSheet.atv / 100).toFixed(2)}/hr</span>
                        </div>
                      )}
                      {rateSheet.skidSteer !== null && (
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Skid Steer:</span>
                          <span className="font-medium">${(rateSheet.skidSteer / 100).toFixed(2)}/hr</span>
                        </div>
                      )}
                      {rateSheet.snowBlower !== null && (
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Snow Blower:</span>
                          <span className="font-medium">${(rateSheet.snowBlower / 100).toFixed(2)}/hr</span>
                        </div>
                      )}
                      {rateSheet.iceMeltMaterial !== null && (
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Ice Melt Material:</span>
                          <span className="font-medium">${(rateSheet.iceMeltMaterial / 100).toFixed(2)}/lb</span>
                        </div>
                      )}
                      {rateSheet.iceMeltApplicationLabor !== null && (
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Ice Melt Application:</span>
                          <span className="font-medium">${(rateSheet.iceMeltApplicationLabor / 100).toFixed(2)}/hr</span>
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      {rateSheet.generalLabor !== null && (
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">General Labor:</span>
                          <span className="font-medium">${(rateSheet.generalLabor / 100).toFixed(2)}/hr</span>
                        </div>
                      )}
                      {rateSheet.operatorLabor !== null && (
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Operator Labor:</span>
                          <span className="font-medium">${(rateSheet.operatorLabor / 100).toFixed(2)}/hr</span>
                        </div>
                      )}
                      {rateSheet.irrigationLabor !== null && (
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Irrigation Labor:</span>
                          <span className="font-medium">${(rateSheet.irrigationLabor / 100).toFixed(2)}/hr</span>
                        </div>
                      )}
                      {rateSheet.emergencyGeneralLabor !== null && (
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Emergency General:</span>
                          <span className="font-medium">${(rateSheet.emergencyGeneralLabor / 100).toFixed(2)}/hr</span>
                        </div>
                      )}
                      {rateSheet.emergencyIrrigationLabor !== null && (
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Emergency Irrigation:</span>
                          <span className="font-medium">${(rateSheet.emergencyIrrigationLabor / 100).toFixed(2)}/hr</span>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </CardContent>
            </Card>
          )}

          {(ticketPin || ticket.locationLabel?.trim() || ticket.locationDescription?.trim()) && (
            <Card className="overflow-hidden" data-testid="card-location">
              {ticketPin && <div className="h-[150px] relative">
                <MapContainer
                  key={ticketPin.join(",")}
                  center={ticketPin}
                  zoom={16}
                  style={{ height: "100%", width: "100%" }}
                  className="z-0"
                  scrollWheelZoom={false}
                  dragging={false}
                  zoomControl={false}
                >
                  <TileLayer
                    attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
                    url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                  />
                  <Marker position={ticketPin} />
                </MapContainer>
              </div>}
              <CardContent className="p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <MapPin className="w-4 h-4 text-primary shrink-0" />
                      <span className="block font-medium text-sm break-words min-w-0" data-testid="text-ticket-location-label">
                        {ticket.locationLabel?.trim() || t(ticketPin ? "workLocation.pinnedLocation" : "workLocation.title")}
                      </span>
                    </div>
                    {ticket.locationDescription && (
                      <p className="text-xs text-muted-foreground mt-1 whitespace-pre-wrap break-words ml-6" data-testid="text-ticket-location-details">
                        {ticket.locationDescription}
                      </p>
                    )}
                  </div>
                  {ticketPin && <a
                    href={`https://www.google.com/maps/search/?api=1&query=${ticketPin.join(",")}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0"
                  >
                    <Button variant="default" size="sm" data-testid="button-navigate">
                      <Navigation className="w-4 h-4 mr-1" />
                      {t('ticketDetail.location')}
                    </Button>
                  </a>}
                </div>
              </CardContent>
            </Card>
          )}

          {(details.ticketType.typeKey !== "rfp_request" || !!ticket.photos?.length) && (
            <Dialog open={showPhotos} onOpenChange={setShowPhotos}>
            <Card data-testid="card-photos">
              <CardHeader className="pb-2 flex-row items-center justify-between space-y-0">
                <CardTitle className="text-sm flex items-center gap-2">
                  <ImageIcon className="w-4 h-4" />
                  {t('ticketDetail.photos')} ({ticket.photos?.length ?? 0})
                </CardTitle>
                <div className="flex items-center gap-2">
                {details.ticketType.typeKey !== "rfp_request" && currentUser?.activeRole !== "field"
                  && (!["crew_supervisor", "field_manager", "chemical_manager", "irrigation_manager", "shop_manager", "landscape_supervisor"].includes(currentUser?.activeRole ?? "")
                    || ticket.assignedToId === currentUser?.id) && (
                  <AddTicketPhotos key={ticket.id} ticketId={ticket.id} companyId={ticket.companyId} />
                )}
                {!!ticket.photos?.length && (
                <DialogTrigger asChild>
                  <Button variant="ghost" size="sm" onClick={(event) => { photoTriggerRef.current = event.currentTarget; }}>{t("ticketDetail.viewAllPhotos")}</Button>
                </DialogTrigger>
                )}
                </div>
              </CardHeader>
              <CardContent className="pb-3">
                {!ticket.photos?.length && <p className="text-sm text-muted-foreground" data-testid="text-no-ticket-photos">{t("ticketDetail.noPhotosYet")}</p>}
                <div className="flex flex-wrap gap-1.5">
                  {(ticket.photos ?? []).slice(0, 5).map((photo: string, index: number) => {
                    const photoUrl = photo.startsWith("/objects/") 
                      ? photo 
                      : `/objects/${photo.replace(/^\/[^/]+\/[^/]+\//, "")}`;
                    return (
                      <DialogTrigger asChild key={index}>
                        <button
                          type="button"
                          onClick={(event) => { photoTriggerRef.current = event.currentTarget; }}
                          className="h-[54px] w-[54px] shrink-0 overflow-hidden rounded-md border"
                          data-testid={`photo-thumb-${index}`}
                        >
                          {brokenPhotoUrls.has(photoUrl) ? (
                            <span className="grid h-full w-full place-items-center bg-muted">
                              <ImageIcon className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                              <span className="sr-only">{`Ticket photo ${index + 1}`}</span>
                            </span>
                          ) : (
                            <img
                              src={photoUrl}
                              alt={`Ticket photo ${index + 1}`}
                              className="block h-full w-full object-cover"
                              onError={() => markPhotoBroken(photoUrl)}
                            />
                          )}
                        </button>
                      </DialogTrigger>
                    );
                  })}
                  {(ticket.photos?.length ?? 0) > 5 && (
                    <DialogTrigger asChild>
                      <button
                        type="button"
                        onClick={(event) => { photoTriggerRef.current = event.currentTarget; }}
                        className="grid h-[54px] w-[54px] shrink-0 place-items-center rounded-md border bg-muted/50 text-[12px] font-semibold"
                        data-testid="button-photos-more"
                        aria-label={`View ${(ticket.photos?.length ?? 0) - 5} more photos`}
                      >
                        +{(ticket.photos?.length ?? 0) - 5}
                      </button>
                    </DialogTrigger>
                  )}
                </div>
              </CardContent>
            </Card>
            <DialogContent
              className="max-w-4xl"
              aria-describedby={undefined}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                photoTriggerRef.current?.focus();
              }}
            >
              <DialogHeader>
                <DialogTitle>{t("ticketDetail.photos")} · {ticket.photos?.length ?? 0}</DialogTitle>
              </DialogHeader>
              <div className="grid max-h-[70vh] grid-cols-2 gap-2 overflow-auto sm:grid-cols-3 md:grid-cols-4">
                {(ticket.photos ?? []).map((photo: string, index: number) => {
                  const photoUrl = photo.startsWith("/objects/")
                    ? photo
                    : `/objects/${photo.replace(/^\/[^/]+\/[^/]+\//, "")}`;
                  return (
                    <a
                      key={index}
                      href={photoUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rounded-lg overflow-hidden border hover:ring-2 hover:ring-primary transition-all"
                      data-testid={`photo-thumbnail-${index}`}
                    >
                      {brokenPhotoUrls.has(photoUrl) ? (
                        <span className="grid h-[120px] w-full place-items-center bg-muted">
                          <ImageIcon className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                          <span className="sr-only">{`Ticket photo ${index + 1}`}</span>
                        </span>
                      ) : (
                        <img
                          src={photoUrl}
                          alt={`Ticket photo ${index + 1}`}
                          className="block w-full h-[120px] object-cover"
                          onError={() => markPhotoBroken(photoUrl)}
                        />
                      )}
                    </a>
                  );
                })}
              </div>
            </DialogContent>
            </Dialog>
          )}

          {(supportsDocuments || (ticket.workType === "estimate_request" && !!ticket.documents?.length)) && (
            <Card data-testid="card-documents">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <FileText className="w-4 h-4" />
                  {t('ticketDetail.documents')} ({ticket.documents?.length ?? 0})
                </CardTitle>
                {supportsDocuments && isAdminOrOffice && currentUser?.activeCompanyId && <AddTicketDocuments
                  key={`${ticket.id}:${currentUser.activeCompanyId}:${currentUser.id}`}
                  ticketId={ticket.id} companyId={currentUser.activeCompanyId} />}
              </CardHeader>
              <CardContent className="pb-3">
                <div className="space-y-2">
                  {!ticket.documents?.length && <p className="text-sm text-muted-foreground">{t("ticketDetail.noDocuments")}</p>}
                  {(ticket.documents ?? []).map((doc, index) => {
                    const docUrl = doc.startsWith("/objects/") 
                      ? doc 
                      : `/objects/${doc.replace(/^\/[^/]+\/[^/]+\//, "")}`;
                    const fileName = ticket.documentNames?.[index] || `Document ${index + 1}`;
                    return (
                      <a
                        key={index}
                        href={docUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-2 p-2 rounded-md border hover:ring-2 hover:ring-primary transition-all bg-muted/30"
                        data-testid={`document-link-${index}`}
                      >
                        <FileText className="w-4 h-4 text-muted-foreground shrink-0" />
                        <span className="block text-sm truncate flex-1">{fileName}</span>
                        <ExternalLink className="w-3 h-3 text-muted-foreground shrink-0" />
                      </a>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          )}

          {isAdminOrOffice && (isComplete || currentStatus?.isFinal === "true") && ticket.customerId && (
            <Card data-testid="card-overview-send-email">
              <CardContent className="p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Mail className="w-4 h-4 text-muted-foreground shrink-0" />
                    <div>
                      <p className="text-sm font-medium">{t('ticketDetail.workCompletedEmailTitle')}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">{t('ticketDetail.workCompletedEmailHint')}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {canRecordWork && ticketWork?.editable !== false && (
                      <Button variant="ghost" size="sm" onClick={() => setRecordWorkMode("edit")} data-testid="button-overview-edit-work">
                        <Pencil className="w-3.5 h-3.5 mr-1" />
                        {t('recordWork.titleEdit')}
                      </Button>
                    )}
                  </div>
                </div>
                {!ticket.workSummaryForCustomer && (
                  <div className="flex items-center gap-2 p-2 rounded-md bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800">
                    <AlertCircle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                    <p className="text-xs text-amber-700 dark:text-amber-300">{t('ticketDetail.missingWorkSummary')}</p>
                  </div>
                )}
                {contactEmailOptions.length > 0 ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label className="text-xs text-muted-foreground">{t('ticketDetail.selectRecipients')}</Label>
                      <button
                        type="button"
                        className="text-xs text-muted-foreground hover:underline"
                        data-testid="button-overview-select-all-recipients"
                        onClick={() => {
                          const allEmails = contactEmailOptions.map(o => o.email);
                          const allSelected = allEmails.every(e => selectedRecipientEmails.has(e));
                          if (allSelected) {
                            setSelectedRecipientEmails(new Set());
                          } else {
                            setSelectedRecipientEmails(new Set(allEmails));
                          }
                        }}
                      >
                        {contactEmailOptions.every(o => selectedRecipientEmails.has(o.email)) ? t('common.clear') : t('common.select')}
                      </button>
                    </div>
                    <div className="space-y-1">
                      {contactEmailOptions.map((opt) => (
                        <label
                          key={opt.email}
                          className="flex items-center gap-2 text-sm cursor-pointer rounded p-1 hover-elevate"
                          data-testid={`checkbox-overview-recipient-${opt.email}`}
                        >
                          <Checkbox
                            checked={selectedRecipientEmails.has(opt.email)}
                            onCheckedChange={(checked) => {
                              setSelectedRecipientEmails(prev => {
                                const next = new Set(prev);
                                if (checked) next.add(opt.email);
                                else next.delete(opt.email);
                                return next;
                              });
                            }}
                          />
                          <span>{opt.label}{opt.isPrimary ? " (Primary)" : ""}</span>
                        </label>
                      ))}
                    </div>
                    {ticket.completionEmailSentAt && (
                      <p className="text-xs text-muted-foreground">
                        {t('ticketDetail.lastSent')}: {formatDistanceToNow(new Date(ticket.completionEmailSentAt as unknown as string), { addSuffix: true })}
                      </p>
                    )}
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span className="inline-block">
                          <Button
                            variant="default"
                            onClick={() => {
                              const emails = Array.from(selectedRecipientEmails);
                              if (emails.length > 0) {
                                const resend = !!(ticket.completionEmailSentAt);
                                sendCompletionEmailMutation.mutate({ toEmails: emails, resend });
                              }
                            }}
                            disabled={sendCompletionEmailMutation.isPending || selectedRecipientEmails.size === 0 || !ticket.workSummaryForCustomer}
                            data-testid="button-overview-send-completion-email"
                          >
                            {sendCompletionEmailMutation.isPending ? (
                              <Loader2 className="w-4 h-4 animate-spin mr-2" />
                            ) : (
                              <Send className="w-4 h-4 mr-2" />
                            )}
                            {ticket.completionEmailSentAt ? t('ticketDetail.resendEmail') : t('ticketDetail.sendCompletionEmail')} ({selectedRecipientEmails.size})
                          </Button>
                        </span>
                      </TooltipTrigger>
                      {!ticket.workSummaryForCustomer && (
                        <TooltipContent>{t('ticketDetail.noRecapYet')}</TooltipContent>
                      )}
                    </Tooltip>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {t('customers.noCustomersFound')}
                  </p>
                )}
              </CardContent>
            </Card>
          )}
          </div>
        </div>
        </div>
      )}

      {activeTab === "workflow" && (
        <div className="space-y-3">
          {(() => {
            const filteredStatuses = getFilteredWorkflowStatuses(sortedStatuses, {
              isRfp,
              rfpStage,
              currentStatusId: ticket.currentStatusId,
              statusHistory,
            });

            const selectedStatus = filteredStatuses.find(s => s.id === selectedStatusId) ?? currentStatus;

            // Use history to determine completion instead of just displayOrder
            const visitedIds = new Set(statusHistory.map(h => h.toStatusId));

            const getStepState = (status: typeof filteredStatuses[number]) => {
              const isCurrent = status.id === ticket.currentStatusId;
              const currentStatusOrder = sortedStatuses.find(s => s.id === ticket.currentStatusId)?.displayOrder ?? 0;
              const isCompleted = visitedIds.has(status.id) && !isCurrent
                && (parseInt(String(status.displayOrder)) <= parseInt(String(currentStatusOrder)));
              return { isCurrent, isCompleted, isPending: !isCompleted && !isCurrent };
            };

            const selectedState = selectedStatus ? getStepState(selectedStatus) : null;
            const selectedStatusFields = selectedStatus?.fields || [];

            return (
              <>
                <TicketWorkflowStepper
                  filteredStatuses={filteredStatuses}
                  sortedStatuses={sortedStatuses}
                  currentStatusId={ticket.currentStatusId}
                  statusHistory={statusHistory}
                  hue={hue}
                  isRfp={isRfp}
                  lockedStatusIds={lockedEstimateStatusIds}
                  expanded={stepperExpanded}
                  onExpand={() => setStepperExpanded(true)}
                  onSelectStatus={(statusId) => setSelectedStatusId(statusId)}
                />

                {selectedStatus && (
                  <div
                    className="rounded-xl border bg-card p-4"
                    style={{ borderColor: `color-mix(in srgb, ${hue} 28%, var(--border))` }}
                    data-testid={`panel-status-${selectedStatus.id}`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="font-semibold">{selectedStatus.name}</p>
                        {selectedStatus.description && (
                          <p className="mt-1 text-sm text-muted-foreground">{selectedStatus.description}</p>
                        )}
                        {isEstimateRequest && isEstimateOwnedStatus(selectedStatus) && !selectedState?.isCurrent && !selectedState?.isCompleted && (
                          isSeededStatus(selectedStatus, "closed_lost") ? (
                            canCloseEstimateLost && (
                              <div className="mt-3" data-testid="estimate-status-closed-lost-action">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => { setEstimateLostError(null); setShowEstimateLostDialog(true); }}
                                  data-testid="button-workflow-close-lost"
                                >
                                  {t("ticketDetail.estimateGuard.closeLost")}
                                </Button>
                              </div>
                            )
                          ) : (
                            <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm" data-testid="estimate-status-guard-hint">
                              <span className="text-muted-foreground">{estimateGuardMessageFor(selectedStatus)}</span>
                              {canReadEstimate && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={creatingEstimateFromGuard || (!linkedEstimate && !ticket.customerId)}
                                  onClick={() => void handleEstimateGuardAction()}
                                  data-testid="button-workflow-estimate-action"
                                >
                                  {creatingEstimateFromGuard && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                                  {linkedEstimate ? t("ticketDetail.estimateGuard.openEstimate") : t("ticketDetail.estimateGuard.createEstimate")}
                                </Button>
                              )}
                            </div>
                          )
                        )}
                        {gateFor(selectedStatus) && gateHint(gateFor(selectedStatus)!)}
                      </div>
                      {selectedState?.isCurrent && (
                        <span
                          className="rounded-full border px-2 py-0.5 text-[11px] font-medium"
                          style={{
                            background: `color-mix(in srgb, ${STATUS_STATE_VAR[deriveStatusState(selectedStatus)]} 13%, var(--background))`,
                            color: `color-mix(in srgb, ${STATUS_STATE_VAR[deriveStatusState(selectedStatus)]} 80%, var(--foreground))`,
                            borderColor: `color-mix(in srgb, ${STATUS_STATE_VAR[deriveStatusState(selectedStatus)]} 28%, transparent)`,
                          }}
                        >
                          {t('statuses.active')}
                        </span>
                      )}
                    </div>

                    {(selectedState?.isCompleted || selectedState?.isCurrent) && selectedStatusFields.length > 0 && (
                      <div className="mt-3 space-y-2">
                        {selectedStatusFields.map(field => {
                          const value = getFieldValue(field.id);
                          const displayValue = value && field.fieldType === "date"
                            ? formatTicketDateField(value)
                            : value;
                          return (
                            <div key={field.id} className="text-sm">
                              <span className="text-muted-foreground">{workflowFieldLabel(field)}: </span>
                              <span className="font-medium">{displayValue || "—"}</span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </>
            );
          })()}
        </div>
      )}

      {activeTab === "comments" && (
        <Card>
          <CardContent className="p-4">
            <TicketConversation key={ticket.id} ticketId={ticket.id} comments={comments} />
          </CardContent>
        </Card>
      )}

      {activeTab === "history" && (
        <div className="space-y-2">
          {statusHistory.length === 0 ? (
            <Card>
              <CardContent className="py-8 text-center">
                <History className="w-8 h-8 mx-auto text-muted-foreground mb-2" />
                <p className="text-sm text-muted-foreground">{t('ticketDetail.activityLog')}</p>
              </CardContent>
            </Card>
          ) : (
            statusHistory.map(entry => {
              const statusName = (id: string) => statuses.find(s => s.id === id)?.name ??
                details.archivedStatuses?.find(s => s.id === id)?.name;
              const toStatus = statusName(entry.toStatusId);
              const fromStatus = entry.fromStatusId ? statusName(entry.fromStatusId) : null;
              
              return (
                <Card key={entry.id} data-testid={`history-${entry.id}`}>
                  <CardContent className="p-4">
                    <div className="flex items-start gap-3">
                      <div className="w-2 h-2 rounded-full bg-muted-foreground mt-2 shrink-0" />
                      <div className="flex-1">
                        <p className="text-sm">
                          {fromStatus ? (
                            <>
                              Changed from <span className="font-medium">{fromStatus}</span> to{" "}
                              <span className="font-medium">{toStatus}</span>
                            </>
                          ) : (
                            <>Ticket created with status <span className="font-medium">{toStatus}</span></>
                          )}
                        </p>
                        {entry.notes && (
                          <p className="text-sm text-muted-foreground mt-1">{entry.notes}</p>
                        )}
                        <p className="text-xs text-muted-foreground mt-1">
                          {new Date(entry.createdAt).toLocaleDateString()} at{" "}
                          {new Date(entry.createdAt).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </p>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              );
            })
          )}
        </div>
      )}

      {activeTab === "emails" && isAdminOrOffice && (
        <div className="space-y-2">
          {(isComplete || currentStatus?.isFinal === "true") && ticket.customerId && (
            <Card>
              <CardContent className="p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-medium">{t('ticketDetail.workCompletedEmailTitle')}</p>
                    <p className="text-xs text-muted-foreground mt-0.5">{t('ticketDetail.workCompletedEmailHint')}</p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {canRecordWork && ticketWork?.editable !== false && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setRecordWorkMode("edit")}
                        data-testid="button-edit-completion-data"
                      >
                        <Pencil className="w-3.5 h-3.5 mr-1" />
                        {t('recordWork.titleEdit')}
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => previewEmailMutation.mutate()}
                      disabled={previewEmailMutation.isPending}
                      data-testid="button-preview-completion-email"
                    >
                      {previewEmailMutation.isPending ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" />
                      ) : (
                        <Eye className="w-3.5 h-3.5 mr-1" />
                      )}
                      {t('ticketDetail.previewEmail')}
                    </Button>
                  </div>
                </div>
                {!ticket.workSummaryForCustomer && (
                  <div className="flex items-center gap-2 p-2.5 rounded-md bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800">
                    <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                    <p className="text-xs text-amber-700 dark:text-amber-300">{t('ticketDetail.missingWorkSummary')}</p>
                  </div>
                )}
                {contactEmailOptions.length > 0 ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label className="text-xs text-muted-foreground">{t('ticketDetail.selectRecipients')}</Label>
                      <button
                        type="button"
                        className="text-xs text-muted-foreground hover:underline"
                        data-testid="button-select-all-recipients"
                        onClick={() => {
                          const allEmails = contactEmailOptions.map(o => o.email);
                          const allSelected = allEmails.every(e => selectedRecipientEmails.has(e));
                          if (allSelected) {
                            setSelectedRecipientEmails(new Set());
                          } else {
                            setSelectedRecipientEmails(new Set(allEmails));
                          }
                        }}
                      >
                        {contactEmailOptions.every(o => selectedRecipientEmails.has(o.email)) ? t('common.clear') : t('common.select')}
                      </button>
                    </div>
                    <div className="space-y-1">
                      {contactEmailOptions.map((opt) => (
                        <label
                          key={opt.email}
                          className="flex items-center gap-2 text-sm cursor-pointer rounded p-1 hover-elevate"
                          data-testid={`checkbox-recipient-${opt.email}`}
                        >
                          <Checkbox
                            checked={selectedRecipientEmails.has(opt.email)}
                            onCheckedChange={(checked) => {
                              setSelectedRecipientEmails(prev => {
                                const next = new Set(prev);
                                if (checked) next.add(opt.email);
                                else next.delete(opt.email);
                                return next;
                              });
                            }}
                          />
                          <span>{opt.label}{opt.isPrimary ? " (Primary)" : ""}</span>
                        </label>
                      ))}
                    </div>
                    {ticket.completionEmailSentAt && (
                      <p className="text-xs text-muted-foreground">
                        {t('ticketDetail.lastSent')}: {formatDistanceToNow(new Date(ticket.completionEmailSentAt as unknown as string), { addSuffix: true })}
                      </p>
                    )}
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span className="inline-block">
                          <Button
                            variant="default"
                            onClick={() => {
                              const emails = Array.from(selectedRecipientEmails);
                              if (emails.length > 0) {
                                const resend = !!(ticket.completionEmailSentAt);
                                sendCompletionEmailMutation.mutate({ toEmails: emails, resend });
                              }
                            }}
                            disabled={sendCompletionEmailMutation.isPending || selectedRecipientEmails.size === 0 || !ticket.workSummaryForCustomer}
                            data-testid="button-send-completion-email"
                          >
                            {sendCompletionEmailMutation.isPending ? (
                              <Loader2 className="w-4 h-4 animate-spin mr-2" />
                            ) : (
                              <Send className="w-4 h-4 mr-2" />
                            )}
                            {ticket.completionEmailSentAt ? t('ticketDetail.resendEmail') : t('ticketDetail.sendCompletionEmail')} ({selectedRecipientEmails.size})
                          </Button>
                        </span>
                      </TooltipTrigger>
                      {!ticket.workSummaryForCustomer && (
                        <TooltipContent>{t('ticketDetail.noRecapYet')}</TooltipContent>
                      )}
                    </Tooltip>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {t('customers.noCustomersFound')}
                  </p>
                )}
              </CardContent>
            </Card>
          )}
          {emailLogs.length === 0 ? (
            <Card>
              <CardContent className="py-8 text-center">
                <Mail className="w-8 h-8 mx-auto text-muted-foreground mb-2" />
                <p className="text-sm text-muted-foreground">
                  {(isComplete || currentStatus?.isFinal === "true")
                    ? t('ticketDetail.sendCompletionEmail')
                    : t('ticketDetail.emailResent')}
                </p>
              </CardContent>
            </Card>
          ) : (
            emailLogs.map((log) => (
              <Card key={log.id} data-testid={`email-log-${log.id}`}>
                <CardContent className="p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="text-sm font-medium truncate">{log.subject}</p>
                        <Badge
                          variant={log.status === "sent" || log.status === "delivered" ? "default" : log.status === "failed" || log.status === "bounced" ? "destructive" : "secondary"}
                          className="text-xs"
                          data-testid={`email-status-${log.id}`}
                        >
                          {log.status}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground mt-1">
                        To: {log.toEmail}
                      </p>
                      {log.customerName && (
                        <p className="text-xs text-muted-foreground">
                          Customer: {log.customerName}
                        </p>
                      )}
                      <p className="text-xs text-muted-foreground mt-1">
                        {log.sentAt
                          ? `Sent ${formatDistanceToNow(new Date(log.sentAt), { addSuffix: true })}`
                          : `Created ${formatDistanceToNow(new Date(log.createdAt), { addSuffix: true })}`}
                      </p>
                      {!!log.errorJson && (
                        <p className="text-xs text-destructive mt-1">
                          Error: {typeof log.errorJson === 'object' && log.errorJson !== null && 'message' in log.errorJson ? String((log.errorJson as any).message) : 'Unknown error'}
                        </p>
                      )}
                    </div>
                    {canEdit && (log.status === "failed" || log.status === "bounced") && (
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => resendEmailMutation.mutate(log.id)}
                        disabled={resendEmailMutation.isPending}
                        data-testid={`button-resend-email-${log.id}`}
                      >
                        <RotateCw className={`w-4 h-4 ${resendEmailMutation.isPending ? "animate-spin" : ""}`} />
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            ))
          )}
        </div>
      )}

      {isAwaitingInvoiceCompletion && (
        <div className="fixed bottom-0 left-0 right-0 p-4 bg-background border-t md:left-64">
          <div className="flex items-center justify-center gap-2 text-muted-foreground">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span className="text-sm">{t('ticketDetail.linkedTickets')}</span>
          </div>
        </div>
      )}

      {schedulingFooter && !isComplete && (canViewVisits || canSkipScheduling || canRecordWork || (isAdminOrOffice && previousStatus)) && (
        <div className="fixed bottom-0 left-0 right-0 z-10 border-t bg-background p-4 md:left-64" data-testid="ticket-scheduling-footer">
          <div className="flex flex-wrap items-center gap-2">
            {canRecordWork && isSeededStatus(currentStatus, "new") && isTaskOrProject && (
              <Button
                size="sm"
                onClick={() => setRecordWorkMode("log_completed")}
                data-testid="button-log-completed-work"
              >
                {t("recordWork.titleLogCompleted")}
              </Button>
            )}
            {canRecordWork && isSeededStatus(currentStatus, "ready_to_schedule") && (
              <Button
                size="sm"
                onClick={() => setRecordWorkMode("record_from_needs_scheduling")}
                data-testid="button-record-work"
              >
                {t("recordWork.titleRecord")}
              </Button>
            )}
            {canViewVisits && <TicketPlacementActions key={scope} ticket={{ id: ticket.id, title: ticket.title }} property={property} />}
            {canSkipScheduling && skipButton()}
            {isAtReadyToSchedule && !isDelegated && canDelegate && <Button variant="outline" size="sm"
              onClick={() => setShowDelegateDialog(true)} data-testid="button-delegate-ticket">
              <UserRoundCheck className="mr-2 h-4 w-4" />{t('ticketDetail.delegateTicket')}
            </Button>}
            {canCloseEstimateLost && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => { setEstimateLostError(null); setShowEstimateLostDialog(true); }}
                disabled={updateStatusMutation.isPending}
                data-testid="button-estimate-mark-lost"
              >
                {t("ticketDetail.estimateGuard.closeLost")}
              </Button>
            )}
            {isAdminOrOffice && previousStatus && !isEstimateOwnedStatus(previousStatus) && <Button variant="outline" size="sm" onClick={handleStepBack}
              disabled={updateStatusMutation.isPending} data-testid="button-step-back">
              <Undo2 className="mr-2 h-4 w-4" />{t("scheduling.ticket.stepBack", "Step back")}
            </Button>}
          </div>
        </div>
      )}
      {skipScope === scope && skipDestination && <SkipSchedulingDialog key={scope}
        ticketId={ticket.id} destination={skipDestination.name} onClose={() => setSkipScope(null)} />}

      {livePrInvoice && !isComplete && !isAwaitingInvoiceCompletion && (
        <div
          className="fixed bottom-0 left-0 right-0 z-10 border-t bg-background p-4 md:left-64"
          data-testid="ticket-invoice-footer-progress"
        >
          <p className="text-center text-sm text-muted-foreground">
            {t("ticketInvoice.footerProgress", {
              step: guidedInvoiceStep({
                status: livePrInvoice.status,
                deliveryState: livePrInvoice.deliveryState ?? "not_sent",
              }),
            })}
          </p>
        </div>
      )}

      {nextStatus && !schedulingFooter && !isComplete && !isAwaitingInvoiceCompletion && !livePrInvoice && (
        <div className="fixed bottom-0 left-0 right-0 p-4 bg-background border-t md:left-64">
          {isAtReadyToSchedule && !isDelegated && canDelegate ? (
            <div className="flex gap-2">
              {isAdminOrOffice && previousStatus && (
                <Button 
                  variant="outline"
                  size="icon"
                  onClick={handleStepBack}
                  disabled={updateStatusMutation.isPending}
                  data-testid="button-step-back"
                >
                  <Undo2 className="w-5 h-5" />
                </Button>
              )}
              <Button 
                variant="outline"
                className="flex-1 h-12 text-base gap-2" 
                onClick={() => setShowDelegateDialog(true)}
                data-testid="button-delegate-ticket"
              >
                <UserRoundCheck className="w-5 h-5" />
                {t('ticketDetail.delegateTicket')}
              </Button>
              {nextGate ? gateHint(nextGate) : <Button
                className="flex-1 h-12 text-base gap-2" 
                onClick={() => handleAdvanceStatus()}
                disabled={updateStatusMutation.isPending}
                data-testid="button-advance-status"
              >
                {updateStatusMutation.isPending ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <>
                    Move to: {nextStatus.name}
                    <ChevronRight className="w-5 h-5" />
                  </>
                )}
              </Button>}
            </div>
          ) : (
            <div className={isRfp ? "flex flex-wrap items-center gap-2" : "flex gap-2"}>
              {isAdminOrOffice && previousStatus && (
                <Button 
                  variant="outline"
                  size="icon"
                  onClick={handleStepBack}
                  disabled={updateStatusMutation.isPending || savingRfpFields}
                  data-testid="button-step-back"
                >
                  <Undo2 className="w-5 h-5" />
                </Button>
              )}
              {waitingInfoStatus && <Button type="button" variant="outline" onClick={() => openStatusDialog(waitingInfoStatus)}
                disabled={updateStatusMutation.isPending || savingRfpFields} data-testid="button-rfp-waiting-info">
                {t("rfpTicket.waitForInfo")}
              </Button>}
              {skipSiteWalkStatus && <Button type="button" variant="outline" onClick={() => openStatusDialog(skipSiteWalkStatus, "Site walk skipped.")}
                disabled={updateStatusMutation.isPending || savingRfpFields} data-testid="button-rfp-skip-site-walk">
                {t("rfpTicket.skipSiteWalk")}
              </Button>}
              {canMarkRfpLost && <Button type="button" variant="outline" onClick={() => setRfpLossScope(scope)}
                disabled={updateStatusMutation.isPending || savingRfpFields} data-testid="button-rfp-mark-lost">
                {t("rfpTicket.markLost")}
              </Button>}
              {canCloseEstimateLost && (
                <Button
                  type="button"
                  variant="outline"
                  className="h-12 shrink-0"
                  onClick={() => { setEstimateLostError(null); setShowEstimateLostDialog(true); }}
                  disabled={updateStatusMutation.isPending}
                  data-testid="button-estimate-mark-lost"
                >
                  {t("ticketDetail.estimateGuard.closeLost")}
                </Button>
              )}
              {nextIsEstimateOwned ? (
                <div
                  className="flex flex-1 flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm"
                  data-testid="footer-estimate-status-guard"
                >
                  <span className="text-muted-foreground">
                    {estimateGuardMessageFor(nextStatus)}
                  </span>
                  {canReadEstimate && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={creatingEstimateFromGuard || (!linkedEstimate && !ticket.customerId)}
                      onClick={() => void handleEstimateGuardAction()}
                      data-testid="button-footer-estimate-action"
                    >
                      {creatingEstimateFromGuard && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                      {linkedEstimate ? t("ticketDetail.estimateGuard.openEstimate") : t("ticketDetail.estimateGuard.createEstimate")}
                    </Button>
                  )}
                </div>
              ) : nextGate ? gateHint(nextGate) : canRecordWork && isSeededStatus(currentStatus, "scheduled") && nextStatus.statusKey === "work_completed" ? (
                <Button
                  className="flex-1 h-12 text-base gap-2"
                  onClick={() => setRecordWorkMode("record_from_scheduled")}
                  data-testid="button-record-work"
                >
                  {t("recordWork.titleRecord")}
                  <ChevronRight className="w-5 h-5" />
                </Button>
              ) : canRecordWork && invoiceCenter.enabled && (currentStatus?.statusKey === "work_completed" || (!currentStatus?.statusKey && currentStatus?.name === "Work Completed")) && !isSeededTicketType(ticketType, "invoice") && ticket.billingBehavior !== "no_invoice" && (ticket.billingBehavior === "invoice_required" || (isSeededTicketType(ticketType, "project") && ticket.workType !== "estimate_request")) ? (
                <Button
                  className="flex-1 h-12 text-base gap-2"
                  onClick={() => startInvoiceMutation.mutate()}
                  disabled={startInvoiceMutation.isPending}
                  data-testid="button-start-invoice"
                >
                  {startInvoiceMutation.isPending ? (
                    <Loader2 className="w-5 h-5 animate-spin" />
                  ) : (
                    <>
                      {t("ticketInvoice.startInvoice")}
                      <ChevronRight className="w-5 h-5" />
                    </>
                  )}
                </Button>
              ) : <Button
                className="flex-1 h-12 text-base gap-2" 
                onClick={() => handleAdvanceStatus()}
                disabled={updateStatusMutation.isPending || savingRfpFields}
                data-testid="button-advance-status"
              >
                {updateStatusMutation.isPending ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <>
                    {isSeededStatus(nextStatus, "decision_received") && isEstimateRequest
                      ? "Record Decision"
                      : `Move to: ${nextStatus.name}`}
                    <ChevronRight className="w-5 h-5" />
                  </>
                )}
              </Button>}
            </div>
          )}
        </div>
      )}

      {canMarkRfpLost && rfpLossScope === scope && currentUser?.activeCompanyId && rfpLossReasons && (
        <RfpLostDialog key={scope} ticketId={ticket.id} companyId={currentUser.activeCompanyId} customerId={ticket.customerId}
          reasons={rfpLossReasons} onClose={() => setRfpLossScope(null)} />
      )}

      {canCloseEstimateLost && (
        <EstimateLostDialog
          open={showEstimateLostDialog}
          onOpenChange={setShowEstimateLostDialog}
          reasons={estimateLossReasons}
          busy={updateStatusMutation.isPending}
          error={estimateLostError}
          onConfirm={handleConfirmEstimateLost}
        />
      )}

      {isComplete && (
        <div className="fixed bottom-0 left-0 right-0 p-4 bg-background border-t md:left-64">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-green-600 dark:text-green-400 flex-1 justify-center">
              <Check className="w-5 h-5" />
              <span className="font-medium">{t('statuses.completed')}</span>
            </div>
            {isAdminOrOffice && previousStatus && (
              <Button 
                variant="outline"
                className="gap-2 shrink-0"
                onClick={handleStepBack}
                disabled={updateStatusMutation.isPending}
                data-testid="button-step-back-completed"
              >
                <Undo2 className="w-4 h-4" />
                {t('ticketDetail.stepBack')}
              </Button>
            )}
          </div>
        </div>
      )}

      <Dialog open={showStatusDialog} onOpenChange={setShowStatusDialog}>
        <DialogContent className="sm:max-w-md max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {isSeededStatus(statuses.find(s => s.id === pendingStatusId), "decision_received") && isEstimateRequest
                ? "Record Decision Outcome" 
                : `Move to: ${statuses.find(s => s.id === pendingStatusId)?.name}`}
            </DialogTitle>
            <DialogDescription>
              {isSeededStatus(statuses.find(s => s.id === pendingStatusId), "decision_received") && isEstimateRequest
                ? "Select Approved to continue to Work Completed, or Denied to close the project."
                : "Fill in the required information to proceed."}
            </DialogDescription>
          </DialogHeader>
          
          <div className="space-y-4 py-4">
            {/* Current status fields section */}
            {currentStatus?.fields && currentStatus.fields.length > 0 && (
              <div className="space-y-4">
                <div className="flex items-center gap-2">
                  <div className="h-px flex-1 bg-border" />
                  <span className="text-xs text-muted-foreground font-medium">Complete: {currentStatus.name}</span>
                  <div className="h-px flex-1 bg-border" />
                </div>
                {currentStatus.fields.map((field) => (
                  <div key={field.id} className="space-y-2">
                    <Label htmlFor={field.id}>
                      {workflowFieldLabel(field)}
                      {field.isRequired === "true" && <span className="text-red-500 ml-1">*</span>}
                    </Label>
                    {field.fieldType === "textarea" ? (
                      <Textarea
                        id={field.id}
                        value={fieldInputs[field.id] || ""}
                        onChange={(e) => setFieldInputs(prev => ({ ...prev, [field.id]: e.target.value }))}
                        placeholder={`Enter ${field.fieldLabel.toLowerCase()}`}
                        data-testid={`input-field-${field.fieldKey}`}
                      />
                    ) : field.fieldType === "select" && field.options ? (
                      <select
                        id={field.id}
                        value={fieldInputs[field.id] || ""}
                        onChange={(e) => setFieldInputs(prev => ({ ...prev, [field.id]: e.target.value }))}
                        className="w-full h-10 px-3 border rounded-md bg-background"
                        data-testid={`select-field-${field.fieldKey}`}
                      >
                        <option value="">Select...</option>
                        {field.options.map((opt) => (
                          <option key={opt} value={opt}>{opt}</option>
                        ))}
                      </select>
                    ) : (
                      <>
                        <Input
                          id={field.id}
                          type={field.fieldType === "number" ? "number" : field.fieldType === "date" ? "date" : "text"}
                          value={fieldInputs[field.id] || ""}
                          onChange={(e) => setFieldInputs(prev => ({ ...prev, [field.id]: e.target.value }))}
                          placeholder={`Enter ${field.fieldLabel.toLowerCase()}`}
                          data-testid={`input-field-${field.fieldKey}`}
                        />
                        {field.fieldType === "date" && (() => {
                          const storedRaw = getFieldValue(field.id);
                          const hasUnparseableLegacy = !!storedRaw && !parseFlexibleCalendarDate(storedRaw);
                          const farDays = dateDistanceWarningDays(fieldInputs[field.id]);
                          return (
                            <>
                              {hasUnparseableLegacy && (
                                <p className="text-xs text-muted-foreground" data-testid={`legacy-date-${field.fieldKey}`}>
                                  {t("ticketDetail.previouslyEntered", { value: storedRaw })}
                                </p>
                              )}
                              {farDays !== null && (
                                <p className="text-xs text-amber-600 dark:text-amber-400" data-testid={`date-warning-${field.fieldKey}`}>
                                  {t("ticketDetail.dateFarWarning", { days: farDays })}
                                </p>
                              )}
                            </>
                          );
                        })()}
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}
            
            {/* Onboarding fields are completed on the checklist, not on entry. */}
            {fieldsOnEntry(statuses.find(s => s.id === pendingStatusId)).length > 0 && (
              <div className="space-y-4">
                <div className="flex items-center gap-2">
                  <div className="h-px flex-1 bg-border" />
                  <span className="text-xs text-muted-foreground font-medium">For: {statuses.find(s => s.id === pendingStatusId)?.name}</span>
                  <div className="h-px flex-1 bg-border" />
                </div>
                {fieldsOnEntry(statuses.find(s => s.id === pendingStatusId)).map((field) => (
                  <div key={field.id} className="space-y-2">
                    <Label htmlFor={field.id}>
                      {workflowFieldLabel(field)}
                      {field.isRequired === "true" && <span className="text-red-500 ml-1">*</span>}
                    </Label>
                    {field.fieldType === "textarea" ? (
                      <Textarea
                        id={field.id}
                        value={fieldInputs[field.id] || ""}
                        onChange={(e) => setFieldInputs(prev => ({ ...prev, [field.id]: e.target.value }))}
                        placeholder={`Enter ${field.fieldLabel.toLowerCase()}`}
                        data-testid={`input-field-${field.fieldKey}`}
                      />
                    ) : field.fieldType === "select" && field.options ? (
                      <select
                        id={field.id}
                        value={fieldInputs[field.id] || ""}
                        onChange={(e) => setFieldInputs(prev => ({ ...prev, [field.id]: e.target.value }))}
                        className="w-full h-10 px-3 border rounded-md bg-background"
                        data-testid={`select-field-${field.fieldKey}`}
                      >
                        <option value="">Select...</option>
                        {field.options.map((opt) => (
                          <option key={opt} value={opt}>{opt}</option>
                        ))}
                      </select>
                    ) : (
                      <>
                        <Input
                          id={field.id}
                          type={field.fieldType === "number" ? "number" : field.fieldType === "date" ? "date" : "text"}
                          value={fieldInputs[field.id] || ""}
                          onChange={(e) => setFieldInputs(prev => ({ ...prev, [field.id]: e.target.value }))}
                          placeholder={`Enter ${field.fieldLabel.toLowerCase()}`}
                          data-testid={`input-field-${field.fieldKey}`}
                        />
                        {field.fieldType === "date" && (() => {
                          const storedRaw = getFieldValue(field.id);
                          const hasUnparseableLegacy = !!storedRaw && !parseFlexibleCalendarDate(storedRaw);
                          const farDays = dateDistanceWarningDays(fieldInputs[field.id]);
                          return (
                            <>
                              {hasUnparseableLegacy && (
                                <p className="text-xs text-muted-foreground" data-testid={`legacy-date-${field.fieldKey}`}>
                                  {t("ticketDetail.previouslyEntered", { value: storedRaw })}
                                </p>
                              )}
                              {farDays !== null && (
                                <p className="text-xs text-amber-600 dark:text-amber-400" data-testid={`date-warning-${field.fieldKey}`}>
                                  {t("ticketDetail.dateFarWarning", { days: farDays })}
                                </p>
                              )}
                            </>
                          );
                        })()}
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}
            
            <div className="space-y-2">
              <Label htmlFor="statusNotes">{t('ticketDetail.statusChangeNotes')}</Label>
              <Textarea
                id="statusNotes"
                value={statusNotes}
                readOnly={!!fixedStatusNote}
                onChange={(e) => setStatusNotes(e.target.value)}
                placeholder="Add any notes about this status change..."
                rows={2}
                data-testid="input-status-notes"
              />
            </div>
          </div>
          
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setShowStatusDialog(false)}>
              {t('common.cancel')}
            </Button>
            <Button 
              onClick={handleConfirmStatusChange}
              disabled={updateStatusMutation.isPending || saveFieldValueMutation.isPending}
              data-testid="button-confirm-status"
            >
              {(updateStatusMutation.isPending || saveFieldValueMutation.isPending) ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                t('common.confirm')
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showStepBackDialog} onOpenChange={(open) => { setShowStepBackDialog(open); if (!open) { setStepBackInvoiceWarning(null); setStepBackNotes(""); } }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{stepBackInvoiceWarning ? "Warning: Invoice Ticket Will Be Deleted" : `Step Back to: ${previousStatus?.name}`}</DialogTitle>
            <DialogDescription>
              {stepBackInvoiceWarning 
                ? "A completed Invoice ticket is linked to this ticket. Stepping back will permanently delete it."
                : "Move this ticket back to the previous status. This will clear any data entered at the steps being undone and be recorded in the workflow history."
              }
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {stepBackInvoiceWarning ? (
              <div className="p-3 rounded-md border border-destructive bg-destructive/10 space-y-2">
                <div className="flex items-center gap-2 text-destructive">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span className="text-sm font-medium">{t('ticketDetail.deleteTicket')}</span>
                </div>
                <p className="text-sm text-muted-foreground">
                  {t("invoicing.stepBackWarning", { title: stepBackInvoiceWarning.invoiceTicketTitle })}
                </p>
                <p className="text-sm font-medium text-destructive">This action cannot be undone.</p>
              </div>
            ) : (
              <>
                <div className="flex items-center gap-3 p-3 rounded-md border">
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <span className="text-sm line-through" data-testid="text-current-status">{currentStatus?.name}</span>
                    <ArrowLeft className="w-4 h-4" />
                    <span className="text-sm font-medium text-foreground" data-testid="text-target-status">{previousStatus?.name}</span>
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="step-back-notes">{t('ticketDetail.statusChangeNotes')}</Label>
                  <Textarea
                    id="step-back-notes"
                    placeholder="Why is this ticket being stepped back?"
                    value={stepBackNotes}
                    onChange={(e) => setStepBackNotes(e.target.value)}
                    rows={3}
                    data-testid="input-step-back-notes"
                  />
                </div>
              </>
            )}
          </div>
          <DialogFooter className="flex gap-2">
            <Button variant="outline" onClick={() => { setShowStepBackDialog(false); setStepBackNotes(""); setStepBackInvoiceWarning(null); }} data-testid="button-cancel-step-back">
              {t('common.cancel')}
            </Button>
            {stepBackInvoiceWarning ? (
              <Button 
                variant="destructive"
                onClick={() => handleConfirmStepBack(true)}
                disabled={updateStatusMutation.isPending}
                data-testid="button-confirm-delete-invoice"
              >
                {updateStatusMutation.isPending ? (
                  <Loader2 className="w-4 h-4 animate-spin mr-2" />
                ) : (
                  <AlertTriangle className="w-4 h-4 mr-2" />
                )}
                Delete Invoice & Step Back
              </Button>
            ) : (
              <Button 
                onClick={() => handleConfirmStepBack()}
                disabled={updateStatusMutation.isPending}
                data-testid="button-confirm-step-back"
              >
                {updateStatusMutation.isPending ? (
                  <Loader2 className="w-4 h-4 animate-spin mr-2" />
                ) : (
                  <Undo2 className="w-4 h-4 mr-2" />
                )}
                {t('ticketDetail.stepBack')}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {showPropertyMaps && customer && (
        <LayerMapViewer
          customerId={customer.id}
          fullScreen
          onClose={() => setShowPropertyMaps(false)}
        />
      )}

      {/* Delegate Ticket Dialog */}
      <Dialog open={showDelegateDialog} onOpenChange={(open) => {
        setShowDelegateDialog(open);
        if (!open) setDelegateTargetId(null);
      }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('ticketDetail.delegateTicket')}</DialogTitle>
            <DialogDescription>
              Choose a team member to handle this work. When they mark it as completed, the ticket will automatically return to you for the final billing steps.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label>{t('ticketDetail.assignedTo')}</Label>
              <Select
                value={delegateTargetId || ""}
                onValueChange={setDelegateTargetId}
              >
                <SelectTrigger data-testid="select-delegate-target">
                  <SelectValue placeholder="Select team member..." />
                </SelectTrigger>
                <SelectContent>
                  {teamMembers
                    .filter(m => m.id !== currentUser?.id)
                    .map((member) => (
                      <SelectItem key={member.id} value={member.id} data-testid={`delegate-option-${member.id}`}>
                        {member.name} ({member.role})
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowDelegateDialog(false)} data-testid="button-cancel-delegate">
              {t('common.cancel')}
            </Button>
            <Button
              onClick={() => {
                if (delegateTargetId) {
                  delegateMutation.mutate(delegateTargetId);
                }
              }}
              disabled={!delegateTargetId || delegateMutation.isPending}
              data-testid="button-confirm-delegate"
            >
              {delegateMutation.isPending ? (
                <Loader2 className="w-4 h-4 animate-spin mr-2" />
              ) : (
                <UserRoundCheck className="w-4 h-4 mr-2" />
              )}
              {t('ticketDetail.delegate')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Create Invoice Ticket Dialog */}
      <Dialog open={showCreateInvoiceDialog} onOpenChange={setShowCreateInvoiceDialog}>
        <DialogContent data-testid="dialog-create-invoice">
          <DialogHeader>
            <DialogTitle>Create Invoice Ticket</DialogTitle>
            <DialogDescription>
              A new Invoice ticket will be created and linked to this ticket. Comments and notes will be copied over.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="create-invoice-title">Invoice Title</Label>
            <Input
              id="create-invoice-title"
              value={createInvoiceTitle}
              onChange={e => setCreateInvoiceTitle(e.target.value)}
              data-testid="input-invoice-title"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCreateInvoiceDialog(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => createInvoiceMutation.mutate()}
              disabled={createInvoiceMutation.isPending || !createInvoiceTitle.trim()}
              data-testid="button-confirm-create-invoice"
            >
              {createInvoiceMutation.isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null}
              Create Invoice
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Ticket Confirmation Dialog */}
      <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('ticketDetail.deleteTicket')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('ticketDetail.deleteConfirm')} {t('ticketDetail.cannotUndo')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-delete">{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => deleteTicketMutation.mutate()}
              disabled={deleteTicketMutation.isPending}
              data-testid="button-confirm-delete"
            >
              {deleteTicketMutation.isPending ? (
                <Loader2 className="w-4 h-4 animate-spin mr-2" />
              ) : null}
              {t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Edit Ticket Dialog */}
      {scheduledCapable && canViewVisits && <TicketVisitsCard ticketId={ticket.id} ticketTitle={ticket.title} property={property} canPlace={!isComplete} />}

      <Dialog open={showEditDialog} onOpenChange={open => { if (!editTicketMutation.isPending) setShowEditDialog(open); }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t(isAdminOrOffice ? "ticketEdit.title" : "ticketEdit.viewFields")}</DialogTitle>
            <DialogDescription>
              {t(isAdminOrOffice ? "ticketEdit.description" : "ticketEdit.readOnlyDescription")}
            </DialogDescription>
          </DialogHeader>

          {!isAdminOrOffice ? (
            <div className="space-y-4">
              {canViewCustomer && <LockedTicketField label={t("ticketEdit.customer")}
                value={customer?.name ?? t("common.none")} reason={editReason("TICKET_EDIT_PERMISSION")} />}
              <LockedTicketField label={t("ticketEdit.type")} value={ticketType.name} reason={editReason("TICKET_EDIT_PERMISSION")} />
              {isTask && <LockedTicketField label={t("tickets.workType")} value={t(`ticketEdit.${editForm.workType}`)}
                reason={editReason("TICKET_EDIT_PERMISSION")} />}
            </div>
          ) : (
          <>
          <fieldset className="space-y-4" disabled={editTicketMutation.isPending}>
            <fieldset className="space-y-3 rounded-md border p-3">
              <legend className="px-1 text-sm font-semibold">{t("ticketEdit.details")}</legend>
            <div className="space-y-2">
              <Label htmlFor="edit-title">{t('newTicket.titleLabel')}</Label>
              <Input
                id="edit-title"
                value={editForm.title}
                onChange={(e) => setEditForm(prev => ({ ...prev, title: e.target.value }))}
                placeholder="Ticket title"
                data-testid="input-edit-title"
              />
            </div>
            
            <div className="space-y-2">
              <Label htmlFor="edit-description">{t('common.description')}</Label>
              <Textarea
                id="edit-description"
                value={editForm.description}
                onChange={(e) => setEditForm(prev => ({ ...prev, description: e.target.value }))}
                placeholder="Ticket description (optional)"
                rows={3}
                data-testid="input-edit-description"
              />
            </div>

              <div className="space-y-2">
                <Label htmlFor="edit-priority">{t('common.priority')}</Label>
                <Select 
                  value={editForm.priority} 
                  onValueChange={(value: "low" | "normal" | "high" | "urgent") => 
                    setEditForm(prev => ({ ...prev, priority: value }))
                  }
                >
                  <SelectTrigger id="edit-priority" data-testid="select-edit-priority">
                    <SelectValue placeholder={t("common.priority")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="low">{t('priorities.low')}</SelectItem>
                    <SelectItem value="normal">{t('priorities.normal')}</SelectItem>
                    <SelectItem value="high">{t('priorities.high')}</SelectItem>
                    <SelectItem value="urgent">{t('priorities.urgent')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </fieldset>

            <fieldset className="space-y-3 rounded-md border p-3">
              <legend className="px-1 text-sm font-semibold">{t("ticketEdit.whoWhere")}</legend>
              {customerEditReason ? (
                <LockedTicketField label={t("ticketEdit.customer")} value={customer?.name ?? t("common.none")} reason={editReason(customerEditReason)} />
              ) : (
                <TicketEditCustomerPicker customer={editCustomer} companyId={editCompanyId}
                  onChange={next => {
                    setEditCustomer(next);
                    setEditForm(prev => ({ ...prev, customerId: next.id }));
                    setEditError(null);
                  }} />
              )}
              {canReassign && (
                <div className="space-y-2">
                  <Label htmlFor="edit-assignee">{t("ticketDetail.assignedTo")}</Label>
                  <Select value={editForm.assignedToId ?? "unassigned"}
                    onValueChange={value => setEditForm(prev => ({ ...prev, assignedToId: value === "unassigned" ? null : value }))}>
                    <SelectTrigger id="edit-assignee" data-testid="select-edit-assignee">
                      <SelectValue placeholder={assignedUser?.email ?? t("common.unassigned")} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unassigned">{t("common.unassigned")}</SelectItem>
                      {teamMembers.map(member => <SelectItem key={member.id} value={member.id}>{member.name} ({member.role})</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <fieldset className="space-y-3 rounded-md border p-3" data-testid="group-ticket-work-location">
                <legend className="px-1 text-sm font-medium">{t("workLocation.title")}</legend>
                {pinMatchesPreviousCustomer && <p className="text-sm text-muted-foreground">{t("ticketEdit.recheckPin")}</p>}
                <WorkLocationFields label={editForm.locationLabel} details={editForm.locationDescription}
                  property={editCustomer && { name: editCustomer.name, address: editPropertyAddress }}
                  onChange={({ label, details }) => setEditForm(prev => ({ ...prev, locationLabel: label, locationDescription: details }))} />
                <WorkLocationPin customerPoint={editCustomerPin}
                  position={editForm.locationLat != null && editForm.locationLng != null ? [editForm.locationLat, editForm.locationLng] : null}
                  onChange={point => setEditForm(prev => ({ ...prev, locationLat: point?.[0] ?? null, locationLng: point?.[1] ?? null }))} />
              </fieldset>
            </fieldset>

            <fieldset className="space-y-3 rounded-md border p-3">
              <legend className="px-1 text-sm font-semibold">{t("ticketEdit.typeSection")}</legend>
              {typeEditReason || !editTypesQuery.isSuccess ? (
                <LockedTicketField label={t("ticketEdit.type")} value={ticketType.name}
                  reason={typeEditReason ? editReason(typeEditReason) : t(editTypesQuery.isError ? "ticketEdit.typesFailed" : "common.loading")} />
              ) : (
                <div className="space-y-2">
                  <Label htmlFor="edit-type">{t("ticketEdit.type")}</Label>
                  <Select value={editForm.ticketTypeId} onValueChange={value => {
                    setEditForm(prev => ({ ...prev, ticketTypeId: value,
                      workType: value === editOriginal.current?.ticketTypeId ? editOriginal.current.workType : "contract" }));
                    setEditError(null);
                  }}>
                    <SelectTrigger id="edit-type" data-testid="select-edit-type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {!editTypes.some(type => type.id === ticketType.id) && <SelectItem value={ticketType.id}>{ticketType.name}</SelectItem>}
                      {editTypes.map(type => (
                        <SelectItem key={type.id} value={type.id} disabled={type.key === "invoice"}>
                          {type.name}{type.key === "invoice" ? ` — ${editReason("TICKET_EDIT_INVOICE_TYPE")}` : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              {editIsTask && (billingLocked && editForm.ticketTypeId === ticketType.id ? (
                <LockedTicketField label={t("tickets.workType")} value={t(`ticketEdit.${editForm.workType}`)}
                  reason={editReason("TICKET_EDIT_BILLING_LOCKED")} />
              ) : (
                <div className="space-y-2">
                  <Label htmlFor="edit-work-type">{t("tickets.workType")}</Label>
                  <Select value={editForm.workType}
                    onValueChange={(value: TaskWork) => setEditForm(prev => ({ ...prev, workType: value }))}>
                    <SelectTrigger id="edit-work-type" data-testid="select-edit-work-type"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="contract">{t("ticketEdit.contract")}</SelectItem>
                      <SelectItem value="extra_work">{t("ticketEdit.extra_work")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              ))}
            </fieldset>

            <fieldset className="space-y-3 rounded-md border p-3">
              <legend className="px-1 text-sm font-semibold">{t("ticketEdit.scheduling")}</legend>
              
              <div className="space-y-2">
                <Label>{t('ticketDetail.dueDate')}</Label>
                {lockSchedule ? (
                  <div className="flex h-9 items-center rounded-md border bg-muted/50 px-3 text-sm text-muted-foreground" data-testid="text-edit-dueDate-readonly">
                    {editForm.dueDate ? format(editForm.dueDate, "MMM d, yyyy") : t('common.none')}
                  </div>
                ) : (
                  <DatePickerField
                    value={editForm.dueDate}
                    onChange={(date) => setEditForm(prev => ({ ...prev, dueDate: date }))}
                    data-testid="input-edit-dueDate"
                  />
                )}
              </div>
            {ticketId && <EditQuotedPriceField ticketId={ticketId} billingBehavior={details?.ticket.billingBehavior}
              estimateReadOnly={estimateQuotedReadOnly}
              eligible={!isEstimateRequest && (isSeededTicketType(ticketType, "task") || (ticketType?.requiresInvoicing !== "false" &&
                (ticketType?.requiresInvoicing === "true" || isSeededTicketType(ticketType, "project"))))}
              value={editForm.quotedPrice} onChange={(quotedPrice) => setEditForm(prev => ({ ...prev, quotedPrice }))} />}
            <div className="space-y-2">
              <Label>{t('ticketDetail.workCompletedDate')}</Label>
              <DatePickerField
                value={editForm.workCompletedDate}
                onChange={(date) => setEditForm(prev => ({ ...prev, workCompletedDate: date }))}
                data-testid="input-edit-workCompletedDate"
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="edit-crew">{t("ticketEdit.fieldCrew")}</Label>
                {lockSchedule ? (
                  <div className="flex h-9 items-center rounded-md border bg-muted/50 px-3 text-sm text-muted-foreground" data-testid="text-edit-crew-readonly">
                    {crewsList.find(c => c.id === editForm.crewId)?.name ?? t('common.none')}
                  </div>
                ) : (
                  <CrewSelect
                    value={editForm.crewId}
                    onChange={(v) => setEditForm((prev) => ({ ...prev, crewId: v }))}
                    crews={crewsList}
                    testId="select-edit-crew"
                  />
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-routeOrder">{t("ticketEdit.routeOrder")}</Label>
                <Input
                  id="edit-routeOrder"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  value={editForm.routeOrder}
                  disabled={lockSchedule}
                  onChange={(e) => setEditForm((prev) => ({ ...prev, routeOrder: e.target.value }))}
                  placeholder="1"
                  data-testid="input-edit-route-order"
                />
              </div>
            </div>
            {lockSchedule && visitGuard?.state === "ready" ? (
              <button
                type="button"
                className="text-left text-xs text-primary underline underline-offset-2"
                data-testid="link-edit-visits-hint"
                onClick={() => { setShowEditDialog(false); focusVisitsCard(150); }}
              >
                {t("scheduling.ticket.editHint", "Change under On the schedule below")}
              </button>
            ) : lockSchedule && !canViewVisits ? (
              <p className="text-xs text-muted-foreground" data-testid="text-edit-visits-managed">{t("scheduling.ticket.managed", "Stops are managed by the office.")}</p>
            ) : lockSchedule && visitGuard?.state === "unknown" ? (
              <p className="text-xs text-muted-foreground" data-testid="text-edit-visits-checking">
                {visitGuard.reason === "error" ? t("scheduling.ticket.checkError", "Couldn't check stops.") : t("scheduling.ticket.checking", "Checking stops…")}{" "}
                {visitGuard.reason === "error" && (
                  <button type="button" className="underline" onClick={visitGuard.retry} data-testid="button-edit-visits-retry">{t("scheduling.retry", "Retry")}</button>
                )}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground" data-testid="text-edit-schedule-hint">
                {t('tickets.crewDateHint')}
              </p>
            )}

            </fieldset>

            {isSeededTicketType(ticketType, "invoice") && (
              <fieldset className="space-y-2 rounded-md border p-3">
                <legend className="px-1 text-sm font-semibold">{t("ticketEdit.invoice")}</legend>
                <Label htmlFor="edit-invoiceCategory">{t('ticketDetail.invoiceCategory')}</Label>
                <Select 
                  value={editForm.invoiceCategory || ""} 
                  onValueChange={(value: "general_maintenance" | "snow") => 
                    setEditForm(prev => ({ ...prev, invoiceCategory: value }))
                  }
                >
                  <SelectTrigger id="edit-invoiceCategory" data-testid="select-edit-invoice-category">
                    <SelectValue placeholder={t("ticketDetail.invoiceCategory")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="general_maintenance">{t("ticketEdit.generalMaintenance")}</SelectItem>
                    <SelectItem value="snow">{t("ticketEdit.snow")}</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {t("ticketEdit.invoiceCategoryHelp")}
                </p>
              </fieldset>
            )}
          </fieldset>
          {editError && <p role="alert" className="text-sm text-destructive">{editError}</p>}
          
          <DialogFooter className="gap-2">
            <Button variant="outline" disabled={editTicketMutation.isPending} onClick={() => setShowEditDialog(false)}>
              {t('common.cancel')}
            </Button>
            <Button 
              onClick={handleSaveEdit}
              disabled={editTicketMutation.isPending || !editForm.title.trim()}
              data-testid="button-save-edit"
            >
              {editTicketMutation.isPending ? (
                <Loader2 className="w-4 h-4 animate-spin mr-2" />
              ) : null}
              {t('common.save')}
            </Button>
          </DialogFooter>
          </>
          )}
        </DialogContent>
      </Dialog>

      {/* Unified Record Work Dialog (TJ2) */}
      {canRecordWork && currentUser?.activeCompanyId && (
        <RecordWorkDialog
          open={recordWorkMode !== null}
          onOpenChange={(open) => { if (!open) setRecordWorkMode(null); }}
          ticketId={ticket.id}
          companyId={currentUser.activeCompanyId}
          customerId={ticket.customerId}
          ticketTitle={ticket.title}
          ticketDescription={ticket.description ?? null}
          mode={recordWorkMode ?? "edit"}
          workData={ticketWork}
          completionPhotoUrls={completionPhotoUrls}
          startInvoiceOnSave={
            invoiceCenter.enabled &&
            !livePrInvoice &&
            !isSeededTicketType(ticketType, "invoice") &&
            ticket.billingBehavior !== "no_invoice" &&
            (ticket.billingBehavior === "invoice_required" ||
              (isSeededTicketType(ticketType, "project") && ticket.workType !== "estimate_request"))
          }
        />
      )}

      {/* Preview Email Dialog */}
      <Dialog open={showPreviewDialog} onOpenChange={setShowPreviewDialog}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('ticketDetail.emailPreviewTitle')}</DialogTitle>
            <DialogDescription>{t('ticketDetail.emailPreviewDescription')}</DialogDescription>
          </DialogHeader>
          <div className="border rounded-md overflow-hidden">
            <iframe
              title="Email Preview"
              srcDoc={previewHtml}
              className="w-full"
              style={{ height: 500, border: 'none' }}
              sandbox="allow-same-origin"
              data-testid="iframe-email-preview"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowPreviewDialog(false)}>{t('common.close')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

    </div>
  );
}

type MobilePhotoRow = {
  id: string;
  ticketId: string;
  storageKey: string;
  contentType: string;
  byteSize: number | null;
  width: number | null;
  height: number | null;
  capturedAt: string;
  createdAt: string;
  uploadedByUserId: string | null;
  signedUrl: string | null;
};

type MobileNoteRow = {
  id: string;
  ticketId: string;
  body: string;
  authorUserId: string | null;
  createdAt: string;
};

function MobilePhotosNotesCard({ ticketId }: { ticketId: string | undefined }) {
  const { t } = useTranslation();
  const photos = useQuery<MobilePhotoRow[]>({
    queryKey: ["/api/tickets", ticketId, "mobile-photos"],
    queryFn: () => apiRequest("GET", `/api/tickets/${ticketId}/mobile-photos`).then((r) => r.json()),
    enabled: !!ticketId,
  });
  const notes = useQuery<MobileNoteRow[]>({
    queryKey: ["/api/tickets", ticketId, "mobile-notes"],
    queryFn: () => apiRequest("GET", `/api/tickets/${ticketId}/mobile-notes`).then((r) => r.json()),
    enabled: !!ticketId,
  });
  const photoList = photos.data ?? [];
  const noteList = notes.data ?? [];
  if (!ticketId || (photoList.length === 0 && noteList.length === 0)) return null;
  return (
    <Card data-testid="card-mobile-captures">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">
          {t("ticketDetail.mobileCaptures", "From the field crew")}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 pt-0">
        {photoList.length > 0 && (
          <div>
            <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">
              {t("ticketDetail.mobilePhotos", "Photos")} ({photoList.length})
            </p>
            <div className="grid grid-cols-3 gap-1.5">
              {photoList.map((p) =>
                p.signedUrl ? (
                  <a
                    key={p.id}
                    href={p.signedUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid={`mobile-photo-${p.id}`}
                  >
                    <img
                      src={p.signedUrl}
                      alt="Mobile crew photo"
                      className="w-full h-20 object-cover rounded-md border"
                    />
                  </a>
                ) : null,
              )}
            </div>
          </div>
        )}
        {noteList.length > 0 && (
          <div>
            <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">
              {t("ticketDetail.mobileNotes", "Notes")} ({noteList.length})
            </p>
            <div className="space-y-2">
              {noteList.map((n) => (
                <div key={n.id} className="text-sm border-l-2 pl-3 py-1">
                  <p className="whitespace-pre-wrap">{n.body}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {formatDistanceToNow(new Date(n.createdAt), { addSuffix: true })}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
