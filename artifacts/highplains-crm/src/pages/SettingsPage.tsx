import { useState, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useLocation, useRouter, Link } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { accessRole } from "../../../../lib/db/src/accessRole";
import { canOpenSettingsPage, settingsReadAllowed } from "../../../../lib/db/src/settingsPages";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { SeasonRecords } from "@/pages/SeasonsPage";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Building2, User, Plus, Pencil, Trash2, X, Phone, Mail, Copy, FileText, Eye, CheckCircle, XCircle, Clock, Loader2, Info } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { Settings, PropertyManagementCompany, PropertyManager, PropertyManagerEmail, PropertyManagerPhone, PropertyManagerWithContacts, QboConnectionStatus } from "@shared/schema";
import ServicePlanTemplatesAdmin from "@/components/ServicePlanTemplatesAdmin";
import ChemicalProductsAdmin from "@/components/ChemicalProductsAdmin";
import CrewsAdmin from "@/pages/CrewsAdmin";
import WorkItemTemplatesAdmin from "@/components/WorkItemTemplatesAdmin";
import ContractSettings from "@/components/contracts/ContractSettings";
import DocumentSettingsCard from "@/components/DocumentSettingsCard";
import MigrationsAdmin from "@/components/MigrationsAdmin";
import { RequiredSqlObjectsCard } from "@/components/RequiredSqlObjectsCard";
import { qboConnectMutationFn } from "@/pages/qboApi";

interface ManagerEmailInput {
  email: string;
  isPrimary: "true" | "false";
}

interface ManagerPhoneInput {
  phone: string;
  phoneType: "personal" | "company";
  isPrimary: "true" | "false";
}

const MONTHS_WITH_KEYS = [
  { value: "Jan", key: "months.jan" }, { value: "Feb", key: "months.feb" }, { value: "Mar", key: "months.mar" },
  { value: "Apr", key: "months.apr" }, { value: "May", key: "months.may" }, { value: "Jun", key: "months.jun" },
  { value: "Jul", key: "months.jul" }, { value: "Aug", key: "months.aug" }, { value: "Sep", key: "months.sep" },
  { value: "Oct", key: "months.oct" }, { value: "Nov", key: "months.nov" }, { value: "Dec", key: "months.dec" },
];

const companySchema = z.object({
  companyName: z.string().min(1, "Company name is required"),
});

const benchmarksSchema = z.object({
  smallPad: z.number().min(0),
  hoaStandard: z.number().min(0),
  hoaComplex: z.number().min(0),
});

const pmCompanySchema = z.object({
  name: z.string().min(1, "Name is required"),
  phone: z.string().optional(),
  email: z.string().email().optional().or(z.literal("")),
  street: z.string().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  zip: z.string().optional(),
  notes: z.string().optional(),
});

const pmManagerSchema = z.object({
  name: z.string().min(1, "Name is required"),
  propertyManagementCompanyId: z.string().min(1, "Company is required"),
  phone: z.string().optional(),
  email: z.string().email().optional().or(z.literal("")),
  notes: z.string().optional(),
});

/**
 * One Settings modal section. Which sections a viewer may open, and whether they
 * may change them (readOnly), is decided by the settings-page registry.
 */
export default function SettingsPage({ section, readOnly = false }: { section: string; readOnly?: boolean }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { user: currentUser } = useAuth();
  const [location, navigate] = useLocation();
  const router = useRouter();
  const search = router.searchHook(router).replace(/^\?/, "");
  
  // Check if user is admin (can see all tabs) vs office (can only see Property Management)
  const isAdmin = currentUser?.accessRole === "admin" || currentUser?.isSuperAdminBool;
  const activeTab = section;
  const chipAction = readOnly ? "cursor-default" : "cursor-pointer hover-elevate active-elevate-2";
  const [mowingMonths, setMowingMonths] = useState<string[]>([]);
  const [cleanupMonths, setCleanupMonths] = useState<string[]>([]);
  // Holds the whole stored flag object so saving never drops flags this page does not show.
  const [featureFlags, setFeatureFlags] = useState<Record<string, unknown>>({});
  
  // Check if user has access to Property Management (admin or office)
  const canAccessPropertyManagement = currentUser?.accessRole === "admin" || currentUser?.accessRole === "office" || currentUser?.isSuperAdminBool;
  
  // Property Management state
  const [pmCompanyDialogOpen, setPmCompanyDialogOpen] = useState(false);
  const [pmManagerDialogOpen, setPmManagerDialogOpen] = useState(false);
  const [editingPmCompany, setEditingPmCompany] = useState<PropertyManagementCompany | null>(null);
  const [editingPmManager, setEditingPmManager] = useState<PropertyManager | null>(null);
  const [managerEmails, setManagerEmails] = useState<ManagerEmailInput[]>([]);
  const [managerPhones, setManagerPhones] = useState<ManagerPhoneInput[]>([]);

  // Settings (including feature flags like invoiceCenter) are company-scoped: key, header and stale-drop all use the captured company.
  const settingsCompanyId = currentUser?.activeCompanyId ?? "";
  const settingsCompanyRef = useRef(settingsCompanyId);
  settingsCompanyRef.current = settingsCompanyId;
  const { data: settings, isLoading } = useQuery<Settings>({
    queryKey: ["/api/settings", settingsCompanyId, currentUser?.id ?? ""],
    queryFn: async ({ signal }) => (await apiRequest("GET", "/api/settings", undefined, { headers: { "X-Company-Id": settingsCompanyId }, signal })).json(),
    // Non-admins only read the safe projection, and only when a page that uses it is visible to them.
    enabled: !!settingsCompanyId && (!!isAdmin || settingsReadAllowed(currentUser, "seasons") || settingsReadAllowed(currentUser, "benchmarks")),
  });
  // A company switch must never let the previous company's flags be saved.
  useEffect(() => { setFeatureFlags({}); }, [settingsCompanyId]);

  
  // Property Management queries
  const { data: pmCompanies = [] } = useQuery<PropertyManagementCompany[]>({
    queryKey: ["/api/property-management-companies"],
  });
  
  const { data: pmManagers = [] } = useQuery<PropertyManager[]>({
    queryKey: ["/api/property-managers"],
  });

  // QBO connection
  const { data: qboStatus, refetch: refetchQboStatus } = useQuery<QboConnectionStatus>({
    queryKey: ["/api/qbo/connection"],
    enabled: isAdmin === true,
  });

  // QBO unbound-count badge — only fetch when connected so we don't show stale counts
  const { data: qboUnboundData } = useQuery<{ activeUnbound: number }>({
    queryKey: ["/api/qbo/customers/unbound-count"],
    enabled: isAdmin === true && qboStatus?.status === "connected",
  });

  const [qboTesting, setQboTesting] = useState(false);

  const qboConnectMutation = useMutation({
    mutationFn: qboConnectMutationFn,
    onSuccess: ({ authorizeUrl }) => {
      window.location.href = authorizeUrl;
    },
    onError: (err: Error) => {
      toast({ title: err.message || t("settings.qbo.oauthError"), variant: "destructive" });
    },
  });

  const qboDisconnectMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("POST", "/api/qbo/disconnect");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/qbo/connection"] });
      toast({ title: t("settings.qbo.statusNotConnected") });
    },
    onError: () => {
      toast({ title: "Failed to disconnect QuickBooks", variant: "destructive" });
    },
  });

  const handleQboTest = async () => {
    setQboTesting(true);
    try {
      const res = await apiRequest("POST", "/api/qbo/test");
      const result = (await res.json()) as { ok: boolean; companyName?: string; error?: string };
      if (result.ok) {
        toast({ title: `${t("settings.qbo.testOk")}${result.companyName ? ` — ${result.companyName}` : ""}` });
        void refetchQboStatus();
      } else {
        toast({ title: `${t("settings.qbo.testFail")}: ${result.error ?? "Unknown error"}`, variant: "destructive" });
      }
    } catch {
      toast({ title: t("settings.qbo.testFail"), variant: "destructive" });
    } finally {
      setQboTesting(false);
    }
  };

  // Handle OAuth redirect params (?qbo=connected or ?qbo=error&reason=...)
  useEffect(() => {
    const params = new URLSearchParams(search);
    const qboParam = params.get("qbo");
    if (!qboParam) return;
    if (qboParam === "connected") {
      toast({ title: t("settings.qbo.oauthSuccess") });
      void refetchQboStatus();
    } else if (qboParam === "error") {
      const reason = params.get("reason") ?? "unknown";
      toast({ title: `${t("settings.qbo.oauthError")}: ${reason}`, variant: "destructive" });
    }
    // Clean up the OAuth params without a reload; the page underneath and the open Settings page stay.
    const rest = search.split("&").filter(part => part && !/^(qbo|reason)=/.test(part)).join("&");
    navigate(rest ? `${location}?${rest}` : location, { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const updateSettingsMutation = useMutation({
    mutationFn: async ({ updates, companyId }: { updates: Partial<Settings>; companyId: string }) => {
      await apiRequest("PATCH", "/api/settings", updates, { headers: { "X-Company-Id": companyId } });
      return companyId;
    },
    onSuccess: (companyId: string) => {
      queryClient.invalidateQueries({ queryKey: ["/api/settings"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/invoices", companyId] });
      if (companyId !== settingsCompanyRef.current) return;
      toast({
        title: t("settings.saved"),
        description: t("settings.savedMsg"),
      });
    },
    onError: (_error, { companyId }) => {
      if (companyId !== settingsCompanyRef.current) return;
      toast({
        title: t("common.error"),
        description: t("settings.saveFailed"),
        variant: "destructive",
      });
    },
  });
  // Capture when the user submits, not when a paused/queued mutation eventually runs.
  const saveSettings = (updates: Partial<Settings>) =>
    updateSettingsMutation.mutate({ updates, companyId: settingsCompanyId });

  const companyForm = useForm<z.infer<typeof companySchema>>({
    resolver: zodResolver(companySchema),
    defaultValues: {
      companyName: "",
    },
  });

  const benchmarksForm = useForm<z.infer<typeof benchmarksSchema>>({
    resolver: zodResolver(benchmarksSchema),
    defaultValues: {
      smallPad: 50,
      hoaStandard: 45,
      hoaComplex: 55,
    },
  });
  
  // Property Management forms
  const pmCompanyForm = useForm<z.infer<typeof pmCompanySchema>>({
    resolver: zodResolver(pmCompanySchema),
    defaultValues: { name: "", phone: "", email: "", street: "", city: "", state: "", zip: "", notes: "" },
  });
  
  const pmManagerForm = useForm<z.infer<typeof pmManagerSchema>>({
    resolver: zodResolver(pmManagerSchema),
    defaultValues: { name: "", propertyManagementCompanyId: "", phone: "", email: "", notes: "" },
  });
  
  // Property Management mutations
  const createPmCompanyMutation = useMutation({
    mutationFn: async (data: z.infer<typeof pmCompanySchema>) => {
      return await apiRequest("POST", "/api/property-management-companies", data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/property-management-companies"] });
      setPmCompanyDialogOpen(false);
      setEditingPmCompany(null);
      pmCompanyForm.reset();
      toast({ title: t("common.success"), description: t("settings.pmCompanyCreated") });
    },
    onError: () => {
      toast({ title: t("common.error"), description: t("settings.pmCompanyCreateFailed"), variant: "destructive" });
    },
  });
  
  const updatePmCompanyMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: z.infer<typeof pmCompanySchema> }) => {
      return await apiRequest("PATCH", `/api/property-management-companies/${id}`, data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/property-management-companies"] });
      setPmCompanyDialogOpen(false);
      setEditingPmCompany(null);
      pmCompanyForm.reset();
      toast({ title: t("common.success"), description: t("settings.pmCompanyUpdated") });
    },
    onError: () => {
      toast({ title: t("common.error"), description: t("settings.pmCompanyUpdateFailed"), variant: "destructive" });
    },
  });
  
  const deletePmCompanyMutation = useMutation({
    mutationFn: async (id: string) => {
      return await apiRequest("DELETE", `/api/property-management-companies/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/property-management-companies"] });
      queryClient.invalidateQueries({ queryKey: ["/api/property-managers"] });
      toast({ title: t("common.delete"), description: t("settings.pmCompanyUpdated") });
    },
    onError: () => {
      toast({ title: t("common.error"), description: t("settings.pmCompanyDeleteFailed"), variant: "destructive" });
    },
  });
  
  const createPmManagerMutation = useMutation({
    mutationFn: async (data: z.infer<typeof pmManagerSchema> & { emails: ManagerEmailInput[]; phones: ManagerPhoneInput[] }) => {
      const { emails, phones, ...managerData } = data;
      const response = await apiRequest("POST", "/api/property-managers", managerData);
      const manager = await response.json() as PropertyManager;
      if (emails.length > 0 || phones.length > 0) {
        await apiRequest("PUT", `/api/property-managers/${manager.id}/contacts`, { emails, phones });
      }
      return manager;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/property-managers"] });
      setPmManagerDialogOpen(false);
      setEditingPmManager(null);
      pmManagerForm.reset();
      setManagerEmails([]);
      setManagerPhones([]);
      toast({ title: t("common.success"), description: t("settings.pmCompanyCreated") });
    },
    onError: () => {
      toast({ title: t("common.error"), description: t("settings.pmManagerCreateFailed"), variant: "destructive" });
    },
  });
  
  const updatePmManagerMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: z.infer<typeof pmManagerSchema> & { emails: ManagerEmailInput[]; phones: ManagerPhoneInput[] } }) => {
      const { emails, phones, ...managerData } = data;
      const manager = await apiRequest("PATCH", `/api/property-managers/${id}`, managerData);
      await apiRequest("PUT", `/api/property-managers/${id}/contacts`, { emails, phones });
      return manager;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/property-managers"] });
      setPmManagerDialogOpen(false);
      setEditingPmManager(null);
      pmManagerForm.reset();
      setManagerEmails([]);
      setManagerPhones([]);
      toast({ title: t("common.success"), description: t("settings.pmManagerUpdated") });
    },
    onError: () => {
      toast({ title: t("common.error"), description: t("settings.pmManagerUpdateFailed"), variant: "destructive" });
    },
  });
  
  const deletePmManagerMutation = useMutation({
    mutationFn: async (id: string) => {
      return await apiRequest("DELETE", `/api/property-managers/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/property-managers"] });
      toast({ title: t("common.delete"), description: t("settings.pmManagerUpdated") });
    },
    onError: () => {
      toast({ title: t("common.error"), description: t("settings.pmManagerDeleteFailed"), variant: "destructive" });
    },
  });
  
  // Property Management handlers
  const handleOpenPmCompanyDialog = (company?: PropertyManagementCompany) => {
    if (company) {
      setEditingPmCompany(company);
      pmCompanyForm.reset({
        name: company.name,
        phone: company.phone || "",
        email: company.email || "",
        street: company.street || "",
        city: company.city || "",
        state: company.state || "",
        zip: company.zip || "",
        notes: company.notes || "",
      });
    } else {
      setEditingPmCompany(null);
      pmCompanyForm.reset({ name: "", phone: "", email: "", street: "", city: "", state: "", zip: "", notes: "" });
    }
    setPmCompanyDialogOpen(true);
  };
  
  const handleOpenPmManagerDialog = async (manager?: PropertyManager) => {
    if (manager) {
      setEditingPmManager(manager);
      pmManagerForm.reset({
        name: manager.name,
        propertyManagementCompanyId: manager.propertyManagementCompanyId,
        phone: manager.phone || "",
        email: manager.email || "",
        notes: manager.notes || "",
      });
      try {
        const response = await fetch(`/api/property-managers/${manager.id}/contacts`, { credentials: "include" });
        if (response.ok) {
          const data = await response.json() as PropertyManagerWithContacts;
          setManagerEmails(data.emails.map(e => ({ email: e.email, isPrimary: e.isPrimary })));
          setManagerPhones(data.phones.map(p => ({ phone: p.phone, phoneType: p.phoneType, isPrimary: p.isPrimary })));
        }
      } catch {
        setManagerEmails([]);
        setManagerPhones([]);
      }
    } else {
      setEditingPmManager(null);
      pmManagerForm.reset({ name: "", propertyManagementCompanyId: "", phone: "", email: "", notes: "" });
      setManagerEmails([]);
      setManagerPhones([]);
    }
    setPmManagerDialogOpen(true);
  };
  
  const handlePmCompanySubmit = pmCompanyForm.handleSubmit((data) => {
    if (editingPmCompany) {
      updatePmCompanyMutation.mutate({ id: editingPmCompany.id, data });
    } else {
      createPmCompanyMutation.mutate(data);
    }
  });
  
  const handlePmManagerSubmit = pmManagerForm.handleSubmit((data) => {
    const submitData = { ...data, emails: managerEmails, phones: managerPhones };
    if (editingPmManager) {
      updatePmManagerMutation.mutate({ id: editingPmManager.id, data: submitData });
    } else {
      createPmManagerMutation.mutate(submitData);
    }
  });

  // Initialize form values when settings or company data load
  useEffect(() => {
    if (settings && !isLoading) {
      companyForm.reset({
        companyName: settings.companyName,
      });

      if (settings.mowingSeasonMonths.length > 0) {
        setMowingMonths(settings.mowingSeasonMonths);
      }

      if (settings.cleanupSeasonMonths.length > 0) {
        setCleanupMonths(settings.cleanupSeasonMonths);
      }

      const parsedBenchmarks = settings.hourlyRateBenchmarks ? JSON.parse(settings.hourlyRateBenchmarks) : {};
      if (Object.keys(parsedBenchmarks).length > 0) {
        benchmarksForm.reset({
          smallPad: parsedBenchmarks.smallPad || 50,
          hoaStandard: parsedBenchmarks.hoaStandard || 45,
          hoaComplex: parsedBenchmarks.hoaComplex || 55,
        });
      }

      setFeatureFlags(parseStoredFlags(settings.featureFlags));
    }
  }, [settings, isLoading]);

  const handleCompanySubmit = companyForm.handleSubmit((data) => {
    saveSettings({ companyName: data.companyName });
  });

  const toggleMonth = (month: string, type: "mowing" | "cleanup") => {
    if (type === "mowing") {
      setMowingMonths((prev) =>
        prev.includes(month) ? prev.filter((m) => m !== month) : [...prev, month]
      );
    } else {
      setCleanupMonths((prev) =>
        prev.includes(month) ? prev.filter((m) => m !== month) : [...prev, month]
      );
    }
  };

  const handleSeasonsSubmit = () => {
    saveSettings({
      mowingSeasonMonths: mowingMonths,
      cleanupSeasonMonths: cleanupMonths,
    });
  };

  const handleBenchmarksSubmit = benchmarksForm.handleSubmit((data) => {
    saveSettings({
      hourlyRateBenchmarks: JSON.stringify(data),
    });
  });

  const handleFeatureFlagToggle = (flag: "tickets_v2" | "forecast_v2" | "qbo_write" | "invoiceCenter") => {
    if (flag === "qbo_write") {
      if (!isAdmin) return;
      if (!featureFlags.qbo_write && !window.confirm("Customers waiting to send will be updated in QuickBooks within 15 minutes.")) return;
    }
    if (flag === "invoiceCenter" && !isAdmin) return;
    setFeatureFlags((prev) => ({ ...prev, [flag]: !(prev[flag] === true) }));
  };

  const handleFeaturesSubmit = () => {
    // Only save flags loaded for the company that is active right now.
    if (!settings || (settings as { companyId?: string }).companyId && (settings as { companyId?: string }).companyId !== settingsCompanyId) return;
    saveSettings({
      featureFlags: JSON.stringify(mergeFeatureFlags(settings?.featureFlags, featureFlags)),
    });
  };

  // The registry is the only visibility rule; a section this viewer cannot see renders nothing.
  if (!canOpenSettingsPage(currentUser, section)) return null;

  if (isLoading) {
    return <p className="text-sm text-muted-foreground">{t("common.loading")}</p>;
  }

  return (
    <div className="space-y-6">
      <Tabs value={activeTab}>

        <TabsContent value="documents"><DocumentSettingsCard readOnly={readOnly} /></TabsContent>
        <TabsContent value="company" className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>{t("settings.companyInfo")}</CardTitle>
              <CardDescription>
                {t("settings.companyInfoDesc")}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <form onSubmit={handleCompanySubmit} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="companyName">{t("settings.companyName")}</Label>
                  <Input
                    id="companyName"
                    {...companyForm.register("companyName")}
                    data-testid="input-company-name"
                  />
                  {companyForm.formState.errors.companyName && (
                    <p className="text-sm text-destructive">
                      {companyForm.formState.errors.companyName.message}
                    </p>
                  )}
                </div>
                <p className="flex items-center gap-2 rounded-md border border-dashed px-3 py-2.5 text-sm text-muted-foreground" data-testid="note-license-moved">
                  <Info className="h-4 w-4 flex-shrink-0" />
                  <span>{t("companyDocuments.settingsMoved")}{" "}
                    <Link href="/dashboard/company-documents" className="font-medium text-foreground underline" data-testid="link-license-moved">{t("companyDocuments.settingsMovedLink")}</Link>
                  </span>
                </p>
                <div className="flex justify-end">
                  <Button
                    type="submit"
                    disabled={updateSettingsMutation.isPending}
                    data-testid="button-save-company"
                  >
                    {updateSettingsMutation.isPending ? t("common.saving") : t("settings.saveChanges")}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="seasons" className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>{t("settings.rail.serviceMonths")}</CardTitle>
              <CardDescription>
                {t("settings.seasonDesc")}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div>
                <Label className="text-base">{t("settings.mowingSeason")}</Label>
                {!readOnly && <p className="text-sm text-muted-foreground mb-3">
                  {t("settings.clickToToggle")}
                </p>}
                <div className="flex flex-wrap gap-2">
                  {MONTHS_WITH_KEYS.map((month) => (
                    <Badge
                      key={month.value}
                      onClick={readOnly ? undefined : () => toggleMonth(month.value, "mowing")}
                      aria-disabled={readOnly || undefined}
                      className={
                        mowingMonths.includes(month.value)
                          ? `bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400 ${chipAction}`
                          : `bg-muted text-muted-foreground ${chipAction}`
                      }
                      data-testid={`badge-mowing-${month.value.toLowerCase()}`}
                    >
                      {t(month.key)}
                    </Badge>
                  ))}
                </div>
              </div>

              <Separator />

              <div>
                <Label className="text-base">{t("settings.cleanupSeason")}</Label>
                {!readOnly && <p className="text-sm text-muted-foreground mb-3">
                  {t("settings.clickToToggle")}
                </p>}
                <div className="flex flex-wrap gap-2">
                  {MONTHS_WITH_KEYS.map((month) => (
                    <Badge
                      key={month.value}
                      onClick={readOnly ? undefined : () => toggleMonth(month.value, "cleanup")}
                      aria-disabled={readOnly || undefined}
                      className={
                        cleanupMonths.includes(month.value)
                          ? `bg-orange-100 text-orange-800 dark:bg-orange-900/30 dark:text-orange-400 ${chipAction}`
                          : `bg-muted text-muted-foreground ${chipAction}`
                      }
                      data-testid={`badge-cleanup-${month.value.toLowerCase()}`}
                    >
                      {t(month.key)}
                    </Badge>
                  ))}
                </div>
              </div>

              {!readOnly && <div className="flex justify-end">
                <Button
                  onClick={handleSeasonsSubmit}
                  disabled={updateSettingsMutation.isPending}
                  data-testid="button-save-seasons"
                >
                  {updateSettingsMutation.isPending ? t("common.saving") : t("settings.saveChanges")}
                </Button>
              </div>}
            </CardContent>
          </Card>
          <section aria-labelledby="season-records-heading" className="space-y-4">
            <h2 id="season-records-heading" className="text-xl font-semibold">{t("settings.rail.seasonRecords")}</h2>
            <SeasonRecords readOnly={readOnly} />
          </section>
        </TabsContent>

        <TabsContent value="benchmarks" className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>{t("settings.tabs.benchmarks")}</CardTitle>
              <CardDescription>
                {t("settings.companyInfoDesc")}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <form onSubmit={handleBenchmarksSubmit} className="space-y-4">
                <fieldset disabled={readOnly} className="grid grid-cols-1 md:grid-cols-2 gap-4" data-testid="fieldset-benchmarks">
                  <div className="space-y-2">
                    <Label htmlFor="smallPad">Small Pad</Label>
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">$</span>
                      <Input
                        id="smallPad"
                        type="number"
                        {...benchmarksForm.register("smallPad", { valueAsNumber: true })}
                        className="pl-7"
                        data-testid="input-small-pad"
                      />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="hoaStandard">HOA Standard</Label>
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">$</span>
                      <Input
                        id="hoaStandard"
                        type="number"
                        {...benchmarksForm.register("hoaStandard", { valueAsNumber: true })}
                        className="pl-7"
                        data-testid="input-hoa-standard"
                      />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="hoaComplex">HOA Complex</Label>
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">$</span>
                      <Input
                        id="hoaComplex"
                        type="number"
                        {...benchmarksForm.register("hoaComplex", { valueAsNumber: true })}
                        className="pl-7"
                        data-testid="input-hoa-complex"
                      />
                    </div>
                  </div>
                </fieldset>

                {!readOnly && <div className="flex justify-end">
                  <Button
                    type="submit"
                    disabled={updateSettingsMutation.isPending}
                    data-testid="button-save-benchmarks"
                  >
                    {updateSettingsMutation.isPending ? t("common.saving") : t("settings.saveChanges")}
                  </Button>
                </div>}
              </form>
            </CardContent>
          </Card>
        </TabsContent>

        {canAccessPropertyManagement && (
        <TabsContent value="property-management" className="space-y-6">
          <Card>
            <CardHeader className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Building2 className="h-5 w-5" />
                  {t("settings.tabs.propertyMgmt")}
                </CardTitle>
                <CardDescription>
                  {t("settings.manage")}
                </CardDescription>
              </div>
              <Button hidden={readOnly} onClick={() => handleOpenPmCompanyDialog()} data-testid="button-add-pm-company" className="w-full sm:w-auto">
                <Plus className="h-4 w-4 mr-2" />
                {t("common.add")}
              </Button>
            </CardHeader>
            <CardContent>
              {pmCompanies.length === 0 ? (
                <p className="text-muted-foreground text-center py-4">{t("common.noResults")}</p>
              ) : (
                <>
                  <div className="hidden sm:block">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t("common.name")}</TableHead>
                          <TableHead>{t("common.phone")}</TableHead>
                          <TableHead>{t("common.email")}</TableHead>
                          <TableHead className="text-right">{t("common.actions")}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {pmCompanies.map((company) => (
                          <TableRow key={company.id} data-testid={`row-pm-company-${company.id}`}>
                            <TableCell className="font-medium">{company.name}</TableCell>
                            <TableCell>{company.phone || "-"}</TableCell>
                            <TableCell>{company.email || "-"}</TableCell>
                            <TableCell className="text-right">
                              <div className="flex justify-end gap-2">
                                <Button hidden={readOnly} size="icon" variant="ghost" onClick={() => handleOpenPmCompanyDialog(company)} data-testid={`button-edit-pm-company-${company.id}`}>
                                  <Pencil className="h-4 w-4" />
                                </Button>
                                <Button hidden={readOnly} size="icon" variant="ghost" onClick={() => deletePmCompanyMutation.mutate(company.id)} data-testid={`button-delete-pm-company-${company.id}`}>
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                  <div className="sm:hidden space-y-3">
                    {pmCompanies.map((company) => (
                      <div key={company.id} className="border rounded-md p-3 space-y-2" data-testid={`card-pm-company-${company.id}`}>
                        <div className="flex items-center justify-between gap-2">
                          <p className="font-medium text-sm" data-testid={`text-pm-company-name-${company.id}`}>{company.name}</p>
                          <div className="flex gap-1">
                            <Button hidden={readOnly} size="icon" variant="ghost" onClick={() => handleOpenPmCompanyDialog(company)} data-testid={`button-edit-pm-company-m-${company.id}`}>
                              <Pencil className="h-4 w-4" />
                            </Button>
                            <Button hidden={readOnly} size="icon" variant="ghost" onClick={() => deletePmCompanyMutation.mutate(company.id)} data-testid={`button-delete-pm-company-m-${company.id}`}>
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </div>
                        {company.phone && (
                          <p className="text-xs text-muted-foreground flex items-center gap-1" data-testid={`text-pm-company-phone-${company.id}`}><Phone className="w-3 h-3" /> {company.phone}</p>
                        )}
                        {company.email && (
                          <p className="text-xs text-muted-foreground flex items-center gap-1" data-testid={`text-pm-company-email-${company.id}`}><Mail className="w-3 h-3" /> {company.email}</p>
                        )}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <User className="h-5 w-5" />
                  {t("settings.tabs.propertyMgmt")}
                </CardTitle>
                <CardDescription>
                  {t("settings.manage")}
                </CardDescription>
              </div>
              <div className="flex flex-wrap gap-2 w-full sm:w-auto">
                {pmManagers.length > 0 && pmManagers.some(m => m.email) && (
                  <Button 
                    variant="outline"
                    className="flex-1 sm:flex-initial"
                    onClick={() => {
                      const allEmails = pmManagers
                        .map(m => m.email)
                        .filter(Boolean) as string[];
                      if (allEmails.length > 0) {
                        navigator.clipboard.writeText(allEmails.join(", "));
                        toast({
                          title: t("common.success"),
                          description: `${allEmails.length} email${allEmails.length > 1 ? 's' : ''}`,
                        });
                      }
                    }}
                    data-testid="button-copy-all-pm-emails"
                  >
                    <Mail className="h-4 w-4 mr-2" />
                    {t("common.email")}
                  </Button>
                )}
                <Button hidden={readOnly} onClick={() => handleOpenPmManagerDialog()} data-testid="button-add-pm-manager" className="flex-1 sm:flex-initial">
                  <Plus className="h-4 w-4 mr-2" />
                  {t("common.add")}
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              {pmManagers.length === 0 ? (
                <p className="text-muted-foreground text-center py-4">{t("common.noResults")}</p>
              ) : (
                <>
                  <div className="hidden sm:block">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t("common.name")}</TableHead>
                          <TableHead>{t("settings.tabs.company")}</TableHead>
                          <TableHead>{t("common.phone")}</TableHead>
                          <TableHead>{t("common.email")}</TableHead>
                          <TableHead className="text-right">{t("common.actions")}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {pmManagers.map((manager) => {
                          const company = pmCompanies.find((c) => c.id === manager.propertyManagementCompanyId);
                          return (
                            <TableRow key={manager.id} data-testid={`row-pm-manager-${manager.id}`}>
                              <TableCell className="font-medium">{manager.name}</TableCell>
                              <TableCell>{company?.name || "-"}</TableCell>
                              <TableCell>{manager.phone || "-"}</TableCell>
                              <TableCell>
                                {manager.email ? (
                                  <span className="inline-flex items-center gap-1">
                                    {manager.email}
                                    <button
                                      type="button"
                                      className="text-muted-foreground p-0.5 rounded hover-elevate active-elevate-2"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        navigator.clipboard.writeText(manager.email!);
                                        toast({
                                          title: t("common.success"),
                                        });
                                      }}
                                      data-testid={`button-copy-pm-email-${manager.id}`}
                                    >
                                      <Copy className="w-3 h-3" />
                                    </button>
                                  </span>
                                ) : "-"}
                              </TableCell>
                              <TableCell className="text-right">
                                <div className="flex justify-end gap-2">
                                  <Button hidden={readOnly} size="icon" variant="ghost" onClick={() => handleOpenPmManagerDialog(manager)} data-testid={`button-edit-pm-manager-${manager.id}`}>
                                    <Pencil className="h-4 w-4" />
                                  </Button>
                                  <Button hidden={readOnly} size="icon" variant="ghost" onClick={() => deletePmManagerMutation.mutate(manager.id)} data-testid={`button-delete-pm-manager-${manager.id}`}>
                                    <Trash2 className="h-4 w-4" />
                                  </Button>
                                </div>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                  <div className="sm:hidden space-y-3">
                    {pmManagers.map((manager) => {
                      const company = pmCompanies.find((c) => c.id === manager.propertyManagementCompanyId);
                      return (
                        <div key={manager.id} className="border rounded-md p-3 space-y-2" data-testid={`card-pm-manager-${manager.id}`}>
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <p className="font-medium text-sm truncate" data-testid={`text-pm-manager-name-${manager.id}`}>{manager.name}</p>
                              {company && <p className="text-xs text-muted-foreground" data-testid={`text-pm-manager-company-${manager.id}`}>{company.name}</p>}
                            </div>
                            <div className="flex gap-1">
                              <Button hidden={readOnly} size="icon" variant="ghost" onClick={() => handleOpenPmManagerDialog(manager)} data-testid={`button-edit-pm-manager-m-${manager.id}`}>
                                <Pencil className="h-4 w-4" />
                              </Button>
                              <Button hidden={readOnly} size="icon" variant="ghost" onClick={() => deletePmManagerMutation.mutate(manager.id)} data-testid={`button-delete-pm-manager-m-${manager.id}`}>
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </div>
                          </div>
                          {manager.phone && (
                            <p className="text-xs text-muted-foreground flex items-center gap-1" data-testid={`text-pm-manager-phone-${manager.id}`}><Phone className="w-3 h-3" /> {manager.phone}</p>
                          )}
                          {manager.email && (
                            <p className="text-xs text-muted-foreground flex items-center gap-1" data-testid={`text-pm-manager-email-${manager.id}`}>
                              <Mail className="w-3 h-3" /> {manager.email}
                              <span
                                role="button"
                                className="text-muted-foreground p-0.5 rounded hover-elevate active-elevate-2 ml-1 cursor-pointer inline-flex"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  navigator.clipboard.writeText(manager.email!);
                                  toast({ title: t("common.success") });
                                }}
                                data-testid={`button-copy-pm-email-m-${manager.id}`}
                              >
                                <Copy className="w-3 h-3" />
                              </span>
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>
        )}

        <TabsContent value="features" className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>{t("settings.tabs.featureFlags")}</CardTitle>
              <CardDescription>
                {t("settings.manage")}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label htmlFor="tickets-v2" className="text-base">Tickets V2</Label>
                  <p className="text-sm text-muted-foreground">
                    Enhanced ticketing system with advanced features
                  </p>
                </div>
                <Switch
                  id="tickets-v2"
                  checked={featureFlags.tickets_v2 === true}
                  onCheckedChange={() => handleFeatureFlagToggle("tickets_v2")}
                  data-testid="switch-tickets-v2"
                />
              </div>

              <Separator />

              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label htmlFor="forecast-v2" className="text-base">Forecast V2</Label>
                  <p className="text-sm text-muted-foreground">
                    Advanced labor forecasting and planning tools
                  </p>
                </div>
                <Switch
                  id="forecast-v2"
                  checked={featureFlags.forecast_v2 === true}
                  onCheckedChange={() => handleFeatureFlagToggle("forecast_v2")}
                  data-testid="switch-forecast-v2"
                />
              </div>

              <Separator />

              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label htmlFor="qbo-write" className="text-base">QuickBooks Write Access</Label>
                  <p className="text-sm text-muted-foreground">
                    {isAdmin ? "Allow creating and updating QuickBooks records (requires approval)" : "Only admins can change this"}
                  </p>
                </div>
                <Switch
                  id="qbo-write"
                  checked={featureFlags.qbo_write === true}
                  onCheckedChange={() => handleFeatureFlagToggle("qbo_write")}
                  data-testid="switch-qbo-write"
                  disabled={!isAdmin}
                />
              </div>

              <Separator />

              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label htmlFor="invoice-center" className="text-base">{t("invoiceCenter.settings.label")}</Label>
                  <p className="text-sm text-muted-foreground">
                    {isAdmin ? t("invoiceCenter.settings.help") : t("invoiceCenter.settings.adminOnly")}
                  </p>
                </div>
                <Switch
                  id="invoice-center"
                  checked={featureFlags.invoiceCenter === true}
                  onCheckedChange={() => handleFeatureFlagToggle("invoiceCenter")}
                  data-testid="switch-invoice-center"
                  disabled={!isAdmin}
                />
              </div>

              <Separator />

              {/* QBO Connection Card */}
              <div className="space-y-3" data-testid="qbo-connection-section">
                <div>
                  <p className="text-base font-medium">{t("settings.qbo.sectionTitle")}</p>
                  <p className="text-sm text-muted-foreground">{t("settings.qbo.sectionDesc")}</p>
                </div>

                {qboStatus && qboStatus.status !== "not_connected" ? (
                  <div className="rounded-md border p-4 space-y-3">
                    <div className="flex items-center gap-2">
                      {qboStatus.status === "connected" ? (
                        <CheckCircle className="h-4 w-4 text-green-600" />
                      ) : qboStatus.status === "expired" ? (
                        <Clock className="h-4 w-4 text-amber-500" />
                      ) : (
                        <XCircle className="h-4 w-4 text-destructive" />
                      )}
                      <span className="text-sm font-medium" data-testid="qbo-status-text">
                        {qboStatus.status === "connected"
                          ? t("settings.qbo.statusConnected")
                          : qboStatus.status === "expired"
                          ? t("settings.qbo.statusExpired")
                          : qboStatus.status === "revoked"
                          ? t("settings.qbo.statusRevoked")
                          : t("settings.qbo.statusError")}
                      </span>
                    </div>
                    {qboStatus.companyName && (
                      <p className="text-sm text-muted-foreground">
                        <span className="font-medium">{t("settings.qbo.companyLabel")}</span> {qboStatus.companyName}
                      </p>
                    )}
                    {qboStatus.environment && (
                      <p className="text-sm text-muted-foreground">
                        <span className="font-medium">{t("settings.qbo.environmentLabel")}</span>{" "}
                        {qboStatus.environment === "sandbox"
                          ? t("settings.qbo.environmentSandbox")
                          : t("settings.qbo.environmentProduction")}
                      </p>
                    )}
                    {qboStatus.connectedAt && (
                      <p className="text-sm text-muted-foreground">
                        <span className="font-medium">{t("settings.qbo.connectedAt")}</span>{" "}
                        {new Date(qboStatus.connectedAt).toLocaleDateString()}
                      </p>
                    )}
                    {qboStatus.lastErrorMessage && (
                      <p className="text-sm text-destructive">
                        <span className="font-medium">{t("settings.qbo.errorLabel")}</span> {qboStatus.lastErrorMessage}
                      </p>
                    )}
                    <div className="flex gap-2 flex-wrap">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={handleQboTest}
                        disabled={qboTesting || qboStatus.status !== "connected"}
                        data-testid="button-qbo-test"
                      >
                        {qboTesting ? (
                          <><Loader2 className="mr-1 h-3 w-3 animate-spin" />{t("settings.qbo.testing")}</>
                        ) : (
                          t("settings.qbo.testBtn")
                        )}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          if (window.confirm(t("settings.qbo.disconnectConfirm"))) {
                            qboDisconnectMutation.mutate();
                          }
                        }}
                        disabled={qboDisconnectMutation.isPending}
                        data-testid="button-qbo-disconnect"
                      >
                        {qboDisconnectMutation.isPending ? t("settings.qbo.disconnecting") : t("settings.qbo.disconnectBtn")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => qboConnectMutation.mutate()}
                    disabled={qboConnectMutation.isPending}
                    data-testid="button-qbo-connect"
                  >
                    {qboConnectMutation.isPending ? t("settings.qbo.connecting") : t("settings.qbo.connectBtn")}
                  </Button>
                )}
              </div>

              {qboStatus && qboStatus.status === "connected" && (
                <div className="rounded-md border p-4 flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium">{t("settings.qbo.manageCustomersTitle")}</p>
                    <p className="text-sm text-muted-foreground">{t("settings.qbo.manageCustomersDesc")}</p>
                  </div>
                  <Link href="/dashboard/settings/qbo-customers">
                    <Button variant="outline" size="sm" className="shrink-0 gap-2" data-testid="button-qbo-manage-customers">
                      {t("settings.qbo.manageCustomersBtn")}
                      {typeof qboUnboundData?.activeUnbound === "number" && qboUnboundData.activeUnbound > 0 && (
                        <span className="ml-1 rounded-full bg-destructive text-destructive-foreground text-xs px-1.5 py-0.5 leading-none">
                          {qboUnboundData.activeUnbound}
                        </span>
                      )}
                    </Button>
                  </Link>
                </div>
              )}

              <div className="flex justify-end">
                <Button
                  onClick={handleFeaturesSubmit}
                  disabled={updateSettingsMutation.isPending}
                  data-testid="button-save-features"
                >
                  {updateSettingsMutation.isPending ? t("common.saving") : t("settings.saveChanges")}
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="billing" className="space-y-6">
          <BillingSettings readOnly={readOnly} />
        </TabsContent>

        <TabsContent value="service-plans" className="space-y-6">
          <ServicePlanTemplatesAdmin readOnly={readOnly} />
        </TabsContent>

        <TabsContent value="contracts" className="space-y-6">
          <ContractSettings key={currentUser?.activeCompanyId} readOnly={readOnly} />
        </TabsContent>

        <TabsContent value="chemical-products" className="space-y-6">
          <ChemicalProductsAdmin readOnly={readOnly} />
        </TabsContent>

        <TabsContent value="crews" className="space-y-6" data-testid="content-crews">
          <CrewsAdmin readOnly={readOnly} />
        </TabsContent>

        <TabsContent value="work-item-templates" className="space-y-6" data-testid="content-work-item-templates">
          <WorkItemTemplatesAdmin readOnly={readOnly} />
        </TabsContent>

        {/* Database stays admin-only through the registry's seeRoles. */}
        <TabsContent value="database" className="space-y-6" data-testid="content-database">
          <RequiredSqlObjectsCard companyId={currentUser?.activeCompanyId} userId={currentUser?.id} />
          <MigrationsAdmin />
        </TabsContent>

      </Tabs>

      {/* Property Management Company Dialog */}
      <Dialog open={pmCompanyDialogOpen} onOpenChange={setPmCompanyDialogOpen}>
        <DialogContent className="max-h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>{editingPmCompany ? t("common.edit") : t("common.add")}</DialogTitle>
            <DialogDescription>
              {editingPmCompany ? t("settings.manage") : t("settings.manage")}
            </DialogDescription>
          </DialogHeader>
          <Form {...pmCompanyForm}>
            <form onSubmit={handlePmCompanySubmit} className="flex flex-col flex-1 min-h-0">
              <div className="overflow-y-auto flex-1 space-y-4 pr-1">
              <FormField
                control={pmCompanyForm.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("settings.companyName")}</FormLabel>
                    <FormControl>
                      <Input {...field} data-testid="input-pm-company-name" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <FormField
                  control={pmCompanyForm.control}
                  name="phone"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("common.phone")}</FormLabel>
                      <FormControl>
                        <Input {...field} data-testid="input-pm-company-phone" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={pmCompanyForm.control}
                  name="email"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("common.email")}</FormLabel>
                      <FormControl>
                        <Input type="email" {...field} data-testid="input-pm-company-email" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
              <FormField
                control={pmCompanyForm.control}
                name="street"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("common.address")}</FormLabel>
                    <FormControl>
                      <Input {...field} data-testid="input-pm-company-street" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <div className="grid grid-cols-3 sm:grid-cols-3 gap-4">
                <FormField
                  control={pmCompanyForm.control}
                  name="city"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("customers.city")}</FormLabel>
                      <FormControl>
                        <Input {...field} data-testid="input-pm-company-city" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={pmCompanyForm.control}
                  name="state"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("customers.state")}</FormLabel>
                      <FormControl>
                        <Input {...field} data-testid="input-pm-company-state" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={pmCompanyForm.control}
                  name="zip"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("customers.zipCode")}</FormLabel>
                      <FormControl>
                        <Input {...field} data-testid="input-pm-company-zip" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
              <FormField
                control={pmCompanyForm.control}
                name="notes"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("common.notes")}</FormLabel>
                    <FormControl>
                      <Input {...field} data-testid="input-pm-company-notes" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setPmCompanyDialogOpen(false)}>{t("common.cancel")}</Button>
                <Button type="submit" disabled={createPmCompanyMutation.isPending || updatePmCompanyMutation.isPending} data-testid="button-save-pm-company">
                  {createPmCompanyMutation.isPending || updatePmCompanyMutation.isPending ? t("common.saving") : t("common.save")}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {/* Property Manager Dialog */}
      <Dialog open={pmManagerDialogOpen} onOpenChange={setPmManagerDialogOpen}>
        <DialogContent className="max-h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>{editingPmManager ? t("common.edit") : t("common.add")}</DialogTitle>
            <DialogDescription>
              {editingPmManager ? t("settings.manage") : t("settings.manage")}
            </DialogDescription>
          </DialogHeader>
          <Form {...pmManagerForm}>
            <form onSubmit={handlePmManagerSubmit} className="flex flex-col flex-1 min-h-0">
              <div className="overflow-y-auto flex-1 space-y-4 pr-1">
              <FormField
                control={pmManagerForm.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("common.name")} *</FormLabel>
                    <FormControl>
                      <Input {...field} data-testid="input-pm-manager-name" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={pmManagerForm.control}
                name="propertyManagementCompanyId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("settings.tabs.propertyMgmt")}</FormLabel>
                    <Select value={field.value || ""} onValueChange={field.onChange}>
                      <FormControl>
                        <SelectTrigger data-testid="select-pm-manager-company">
                          <SelectValue placeholder={t("common.select")} />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {pmCompanies.map((company) => (
                          <SelectItem key={company.id} value={company.id}>
                            {company.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <Label className="text-sm font-medium flex items-center gap-1"><Mail className="h-4 w-4" /> {t("common.email")}</Label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setManagerEmails([...managerEmails, { email: "", isPrimary: "false" }])}
                    data-testid="button-add-manager-email"
                  >
                    <Plus className="h-4 w-4 mr-1" /> {t("common.add")}
                  </Button>
                </div>
                {managerEmails.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t("common.noResults")}</p>
                ) : (
                  <div className="space-y-2">
                    {managerEmails.map((emailItem, index) => (
                      <div key={index} className="flex items-center gap-2">
                        <Input
                          type="email"
                          value={emailItem.email}
                          onChange={(e) => {
                            const updated = [...managerEmails];
                            updated[index].email = e.target.value;
                            setManagerEmails(updated);
                          }}
                          placeholder="email@example.com"
                          className="flex-1"
                          data-testid={`input-manager-email-${index}`}
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={() => setManagerEmails(managerEmails.filter((_, i) => i !== index))}
                          data-testid={`button-remove-manager-email-${index}`}
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <Label className="text-sm font-medium flex items-center gap-1"><Phone className="h-4 w-4" /> {t("common.phone")}</Label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setManagerPhones([...managerPhones, { phone: "", phoneType: "company", isPrimary: "false" }])}
                    data-testid="button-add-manager-phone"
                  >
                    <Plus className="h-4 w-4 mr-1" /> {t("common.add")}
                  </Button>
                </div>
                {managerPhones.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t("common.noResults")}</p>
                ) : (
                  <div className="space-y-2">
                    {managerPhones.map((phoneItem, index) => (
                      <div key={index} className="flex items-center gap-2">
                        <Input
                          value={phoneItem.phone}
                          onChange={(e) => {
                            const updated = [...managerPhones];
                            updated[index].phone = e.target.value;
                            setManagerPhones(updated);
                          }}
                          placeholder="(555) 123-4567"
                          className="flex-1"
                          data-testid={`input-manager-phone-${index}`}
                        />
                        <Select
                          value={phoneItem.phoneType}
                          onValueChange={(value: "personal" | "company") => {
                            const updated = [...managerPhones];
                            updated[index].phoneType = value;
                            setManagerPhones(updated);
                          }}
                        >
                          <SelectTrigger className="w-28" data-testid={`select-phone-type-${index}`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="company">Company</SelectItem>
                            <SelectItem value="personal">Personal</SelectItem>
                          </SelectContent>
                        </Select>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={() => setManagerPhones(managerPhones.filter((_, i) => i !== index))}
                          data-testid={`button-remove-manager-phone-${index}`}
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <FormField
                control={pmManagerForm.control}
                name="notes"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("common.notes")}</FormLabel>
                    <FormControl>
                      <Input {...field} data-testid="input-pm-manager-notes" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setPmManagerDialogOpen(false)}>{t("common.cancel")}</Button>
                <Button type="submit" disabled={createPmManagerMutation.isPending || updatePmManagerMutation.isPending} data-testid="button-save-pm-manager">
                  {createPmManagerMutation.isPending || updatePmManagerMutation.isPending ? t("common.saving") : t("common.save")}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

interface CompanyUserWithUser {
  id: string;
  userId: string;
  role: string;
  status: string;
  tags: string[] | null;
  user: { id: string; firstName: string; lastName: string; email: string };
}

interface MigrationPreviewTicket {
  ticketId: string;
  title: string;
  ticketType: string;
  currentStatus: string;
  reason: string;
  customerName: string;
}

/** readOnly: tag switches disabled; the invoice migration (an admin-only action, including its dry-run preview) is hidden. */
function BillingSettings({ readOnly = false }: { readOnly?: boolean }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [migrationPreview, setMigrationPreview] = useState<MigrationPreviewTicket[] | null>(null);
  const [migrationRunning, setMigrationRunning] = useState(false);
  const [migrationComplete, setMigrationComplete] = useState(false);

  const { data: teamMembers, isLoading: teamLoading } = useQuery<CompanyUserWithUser[]>({
    queryKey: ["/api/company-users"],
  });

  const toggleBillingTag = async (companyUserId: string, currentTags: string[] | null) => {
    const tags = currentTags || [];
    const newTags = tags.includes("billing")
      ? tags.filter(tag => tag !== "billing")
      : [...tags, "billing"];
    
    try {
      await apiRequest("PATCH", `/api/company-users/${companyUserId}/tags`, { tags: newTags });
      queryClient.invalidateQueries({ queryKey: ["/api/company-users"] });
      toast({ title: t("common.success") });
    } catch (err) {
      toast({ title: t("common.error"), variant: "destructive" });
    }
  };

  const runDryRun = async () => {
    try {
      const res = await apiRequest("POST", "/api/admin/migrate-invoices", { dryRun: true });
      const data = await res.json();
      setMigrationPreview(data.tickets);
      setMigrationComplete(false);
    } catch (err) {
      toast({ title: t("common.error"), variant: "destructive" });
    }
  };

  const executeMigration = async () => {
    setMigrationRunning(true);
    try {
      const res = await apiRequest("POST", "/api/admin/migrate-invoices", { dryRun: false });
      const data = await res.json();
      toast({ title: t("common.success") });
      setMigrationComplete(true);
      setMigrationPreview(null);
      queryClient.invalidateQueries({ queryKey: ["/api/pending-invoices"] });
    } catch (err) {
      toast({ title: t("common.error"), variant: "destructive" });
    } finally {
      setMigrationRunning(false);
    }
  };

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>{t("settings.tabs.billing")}</CardTitle>
          <CardDescription>
            {t("settings.manage")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {teamLoading ? (
            <p className="text-sm text-muted-foreground">{t("common.loading")}</p>
          ) : (
            <div className="space-y-2">
              {teamMembers?.filter(m => m.status === "active" && (accessRole(m.role) === "admin" || accessRole(m.role) === "office")).map(member => (
                <div key={member.id} className="flex items-center justify-between gap-4 p-3 rounded-md border" data-testid={`billing-user-${member.id}`}>
                  <div className="flex items-center gap-3">
                    <User className="w-4 h-4 text-muted-foreground" />
                    <div>
                      <p className="text-sm font-medium">{member.user.firstName} {member.user.lastName}</p>
                      <p className="text-xs text-muted-foreground">{member.role}</p>
                    </div>
                    {(member.tags || []).includes("billing") && (
                      <Badge variant="secondary">billing</Badge>
                    )}
                  </div>
                  <Switch
                    checked={(member.tags || []).includes("billing")}
                    onCheckedChange={() => toggleBillingTag(member.id, member.tags)}
                    disabled={readOnly}
                    data-testid={`toggle-billing-${member.id}`}
                  />
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {!readOnly && <Card>
        <CardHeader>
          <CardTitle>{t("settings.tabs.billing")}</CardTitle>
          <CardDescription>
            {t("settings.manage")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {migrationComplete ? (
            <div className="p-4 rounded-md bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800">
              <p className="text-sm font-medium text-green-800 dark:text-green-300">{t("common.success")}</p>
              <p className="text-xs text-green-600 dark:text-green-400 mt-1">{t("statuses.completed")}</p>
            </div>
          ) : migrationPreview ? (
            <>
              <div className="p-3 rounded-md bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800">
                <p className="text-sm font-medium text-amber-800 dark:text-amber-300">
                  {t("common.preview")}: {migrationPreview.length}
                </p>
              </div>
              {migrationPreview.length > 0 && (
                <>
                  <div className="hidden sm:block">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t("common.title")}</TableHead>
                          <TableHead>{t("common.type")}</TableHead>
                          <TableHead>{t("common.status")}</TableHead>
                          <TableHead>{t("common.customer")}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {migrationPreview.map(item => (
                          <TableRow key={item.ticketId}>
                            <TableCell className="text-sm">{item.title}</TableCell>
                            <TableCell><Badge variant="outline">{item.ticketType}</Badge></TableCell>
                            <TableCell className="text-sm">{item.currentStatus}</TableCell>
                            <TableCell className="text-sm text-muted-foreground">{item.customerName}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                  <div className="sm:hidden space-y-2">
                    {migrationPreview.map(item => (
                      <div key={item.ticketId} className="border rounded-md p-3 space-y-1" data-testid={`card-migration-ticket-${item.ticketId}`}>
                        <p className="text-sm font-medium" data-testid={`text-migration-title-${item.ticketId}`}>{item.title}</p>
                        <div className="flex items-center gap-2 flex-wrap">
                          <Badge variant="outline">{item.ticketType}</Badge>
                          <span className="text-xs text-muted-foreground" data-testid={`text-migration-status-${item.ticketId}`}>{item.currentStatus}</span>
                        </div>
                        <p className="text-xs text-muted-foreground" data-testid={`text-migration-customer-${item.ticketId}`}>{item.customerName}</p>
                      </div>
                    ))}
                  </div>
                </>
              )}
              <div className="flex flex-col sm:flex-row gap-2">
                <Button 
                  onClick={executeMigration} 
                  disabled={migrationRunning || migrationPreview.length === 0}
                  data-testid="button-execute-migration"
                >
                  {migrationRunning ? t("common.loading") : t("common.confirm")}
                </Button>
                <Button variant="outline" onClick={() => setMigrationPreview(null)} data-testid="button-cancel-migration">
                  {t("common.cancel")}
                </Button>
              </div>
            </>
          ) : (
            <Button onClick={runDryRun} variant="outline" data-testid="button-preview-migration">
              <Eye className="w-4 h-4 mr-2" />
              {t("common.preview")}
            </Button>
          )}
        </CardContent>
      </Card>}
    </>
  );
}

/** Stored flags as a plain object; invalid JSON, arrays or null read as no flags. */
export function parseStoredFlags(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/** Saves the shown toggles on top of the stored object, keeping every flag this page does not show. */
export function mergeFeatureFlags(stored: string | null | undefined, edited: Record<string, unknown>): Record<string, unknown> {
  return { ...parseStoredFlags(stored), ...edited };
}
