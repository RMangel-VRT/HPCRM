import { Switch, Route, Redirect, useLocation, Router as WouterRouter } from "wouter";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { AuthProvider, useAuth } from "@/hooks/use-auth";
import { BreadcrumbsProvider } from "@/hooks/use-breadcrumbs";
import { canViewBilling } from "@/lib/billing";
import { DefaultRedirect, LoginRequiredRedirect } from "@/lib/landing";
import { ProtectedRoute } from "@/lib/protected-route";
import { AlertTriangle } from "lucide-react";
import { Component, lazy, Suspense, useEffect, useRef, useState } from "react";
import type { ErrorInfo, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import "@/i18n";
import AppSidebar from "@/components/AppSidebar";
import { usePrefersReducedMotion } from "@/hooks/use-reduced-motion";
import TopbarMenus from "@/components/nav/TopbarMenus";
import { hasSettingsPages } from "../../../lib/db/src/settingsPages";
import { OperationsRedirect, PlantPaletteRedirect, ProjectsInProgressRedirect, QueryPreservingRedirect, SeasonsRedirect, SettingsRedirect } from "@/components/nav/QueryPreservingRedirect";
import SettingsModal from "@/components/settings/SettingsModal";
import { isEstimatesHubPage } from "@/components/nav/estimatesRail";
import { workPage } from "@/components/nav/workNav";
import { isInvoicingPage, useInvoiceCenterFeature } from "@/lib/invoices";
import { WorkPageLayout } from "@/components/nav/WorkPageLayout";
import { snowRailKey } from "@/lib/snow";
import { equipmentRailKey } from "@/lib/shop";
import { LoadingScreen } from "@/components/LoadingScreen";
import HeaderSearch from "@/components/search/HeaderSearch";
import AppBreadcrumb from "@/components/AppBreadcrumb";
import NotificationsDropdown from "@/components/NotificationsDropdown";
import LoginPage from "@/pages/LoginPage";
import SetupPage from "@/pages/SetupPage";
import CommunicationsCenter from "@/pages/CommunicationsCenter";
import EulaPage from "@/pages/EulaPage";
import PrivacyPolicyPage from "@/pages/PrivacyPolicyPage";

const AccessDenied = lazy(() => import("@/pages/AccessDenied"));
const Dashboard = lazy(() => import("@/pages/Dashboard"));
const NotFound = lazy(() => import("@/pages/not-found"));
const SuperAdminHome = lazy(() => import("@/pages/SuperAdminHome"));

const CustomerByQbo = lazy(() => import("@/pages/CustomerByQbo"));
const CustomersList = lazy(() => import("@/pages/CustomersList"));
const CustomerSetupWizard = lazy(() => import("@/pages/CustomerSetupWizard"));
const CustomerEdit = lazy(() => import("@/pages/CustomerEdit"));
const CustomerSetupRedirect = lazy(() => import("@/pages/CustomerEdit").then(m => ({ default: m.CustomerSetupRedirect })));
const CustomerDetail = lazy(() => import("@/pages/CustomerDetail"));
const RevenuePage = lazy(() => import("@/pages/RevenuePage"));
const ToolsPage = lazy(() => import("@/pages/ToolsPage"));
const ContractBuilderPage = lazy(() => import("@/pages/ContractBuilderPage"));
const TicketsList = lazy(() => import("@/pages/TicketsList"));
const TicketDetail = lazy(() => import("@/pages/TicketDetail"));
const NewTicket = lazy(() => import("@/pages/NewTicket"));
// Flag gate: renders today's BillingPage unchanged when Invoice Center is off.
const BillingPage = lazy(() => import("@/pages/InvoicingHub"));
const InvoicingDraftsPage = lazy(() => import("@/pages/InvoicingHub").then(m => ({ default: m.InvoicingDraftsPage })));
const InvoicingInQuickBooksPage = lazy(() => import("@/pages/InvoicingHub").then(m => ({ default: m.InvoicingInQuickBooksPage })));
const InvoicingPaidPage = lazy(() => import("@/pages/InvoicingHub").then(m => ({ default: m.InvoicingPaidPage })));
const MonthlyContractBillingPage = lazy(() => import("@/pages/MonthlyContractBilling"));
const StatementsListPage = lazy(() => import("@/pages/StatementsPage"));
const RevenueByTradePage = lazy(() => import("@/pages/RevenueByTrade"));
const TieOutPage = lazy(() => import("@/pages/TieOut"));
const StatementDetailPage = lazy(() => import("@/pages/StatementsPage").then(m => ({ default: m.StatementDetailPage })));
const InvoicingQboReviewPage = lazy(() => import("@/pages/InvoicingHub").then(m => ({ default: m.InvoicingQboReviewPage })));
const InvoiceEditorPage = lazy(() => import("@/pages/InvoiceEditor"));
const MyTickets = lazy(() => import("@/pages/MyTickets"));
const UsersPage = lazy(() => import("@/pages/UsersPage"));
const PropertyMapsPage = lazy(() => import("@/pages/PropertyMapsPage"));
const SchedulingPage = lazy(() => import("@/pages/SchedulingPage"));
const RoutesPage = lazy(() => import("@/pages/RoutesPage"));
const EquipmentList = lazy(() => import("@/pages/EquipmentList"));
const EquipmentDetail = lazy(() => import("@/pages/EquipmentDetail"));
const NewEquipment = lazy(() => import("@/pages/NewEquipment"));
const LegacyEquipmentTicketRedirect = lazy(() => import("@/pages/LegacyEquipmentTicketRedirect"));
const ShopBoard = lazy(() => import("@/pages/shop/ShopBoard"));
const EquipmentOverview = lazy(() => import("@/pages/equipment/EquipmentOverview"));
const EquipmentRenewals = lazy(() => import("@/pages/equipment/EquipmentRenewals"));
const EquipmentAccounts = lazy(() => import("@/pages/equipment/EquipmentAccounts"));
const EquipmentReplacement = lazy(() => import("@/pages/equipment/EquipmentReplacement"));
const EquipmentCosts = lazy(() => import("@/pages/equipment/EquipmentCosts"));
const ShopJob = lazy(() => import("@/pages/shop/ShopJob"));
const MeterCheck = lazy(() => import("@/pages/shop/MeterCheck"));
const PartsToGet = lazy(() => import("@/pages/shop/PartsToGet"));
const ServiceSchedule = lazy(() => import("@/pages/shop/ServiceSchedule"));
const WorkHistory = lazy(() => import("@/pages/shop/WorkHistory"));
const ServicePlans = lazy(() => import("@/pages/shop/ServicePlans"));
const ContractCenterPage = lazy(() => import("@/pages/ContractCenterPage"));
const NewContractPage = lazy(() => import("@/pages/NewContractPage"));
const ContractPage = lazy(() => import("@/pages/ContractPage"));
const ActiveCustomersPage = lazy(() => import("@/pages/ActiveCustomersPage"));
const ContractsOverview = lazy(() => import("@/pages/ContractsOverview"));
const SnowEventsList = lazy(() => import("@/pages/SnowEventsList"));
const SnowEventDetail = lazy(() => import("@/pages/SnowEventDetail"));
const NewSnowEvent = lazy(() => import("@/pages/NewSnowEvent"));
const SnowRunSheet = lazy(() => import("@/pages/SnowRunSheet"));
const SnowEquipment = lazy(() => import("@/pages/SnowEquipment"));
const SnowHistory = lazy(() => import("@/pages/SnowHistory"));
const SnowGuide = lazy(() => import("@/pages/SnowGuide"));
const SnowGuideProperty = lazy(() => import("@/pages/SnowGuideProperty"));
const SnowPlanPage = lazy(() => import("@/pages/SnowPlan"));
const SnowTeamsPage = lazy(() => import("@/pages/SnowTeams"));
const SnowPeoplePage = lazy(() => import("@/pages/SnowPeople"));
const ReportsPage = lazy(() => import("@/pages/ReportsPage"));
const LegacyProposalRedirect = lazy(() => import("@/pages/LegacyProposalRedirect"));
const CrewWorksheetMaker = lazy(() => import("@/pages/CrewWorksheetMaker"));
const CrewWorksheetDraft = lazy(() => import("@/pages/CrewWorksheetDraft"));
const CrewWorksheetPrint = lazy(() => import("@/pages/CrewWorksheetPrint"));
const NotificationsPage = lazy(() => import("@/pages/NotificationsPage"));
const MentionsPage = lazy(() => import("@/pages/MentionsPage"));
const VisualScopeList = lazy(() => import("@/pages/VisualScopeList"));
const VisualScopeDraft = lazy(() => import("@/pages/VisualScopeDraft"));
const CustomerRouteMap = lazy(() => import("@/pages/CustomerRouteMap"));
const FieldCustomerList = lazy(() => import("@/pages/FieldCustomerList"));
const CampaignsList = lazy(() => import("@/pages/CampaignsList"));
const MyBatchesPage = lazy(() => import("@/pages/MyBatchesPage"));
const CampaignDetail = lazy(() => import("@/pages/CampaignDetail"));
const CampaignItemDetail = lazy(() => import("@/pages/CampaignItemDetail"));
const SeasonDetail = lazy(() => import("@/pages/SeasonDetail"));
const ServiceChecklistsPage = lazy(() => import("@/pages/ServiceChecklistsPage"));
const PropertyDetail = lazy(() => import("@/pages/PropertyDetail"));
const FlagsInboxPage = lazy(() => import("@/pages/FlagsInboxPage"));
const FlagDetailPage = lazy(() => import("@/pages/FlagDetailPage"));
const PlantLibrary = lazy(() => import("@/pages/PlantLibrary"));
const PlantMatches = lazy(() => import("@/pages/PlantMatches"));
const EstimatesBoardPage = lazy(() => import("@/pages/EstimatesBoardPage"));
const ProjectCenterPage = lazy(() => import("@/pages/ProjectCenterPage"));
const NewEstimateRequestPage = lazy(() => import("@/pages/NewEstimateRequestPage"));
const BidsBoardPage = lazy(() => import("@/pages/BidsBoardPage"));
const EstimateBuilderList = lazy(() => import("@/pages/EstimateBuilderList"));
const EstimateBuilder = lazy(() => import("@/pages/EstimateBuilder"));
const HardscapeCatalog = lazy(() => import("@/pages/HardscapeCatalog"));
const IrrigationCatalog = lazy(() => import("@/pages/IrrigationCatalog"));
const EquipmentFeesCatalog = lazy(() => import("@/pages/EquipmentFeesCatalog"));
const ServicesCatalog = lazy(() => import("@/pages/ServicesCatalog"));
const LaborRatesPreview = lazy(() => import("@/pages/LaborRatesPreview"));
const QuickBooksSetup = lazy(() => import("@/pages/QuickBooksSetup"));
const CampaignGeneratePage = lazy(() => import("@/pages/CampaignGeneratePage"));
const CompanyDocumentsPage = lazy(() => import("@/pages/CompanyDocumentsPage"));

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("App ErrorBoundary caught:", error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex items-center justify-center min-h-screen p-6">
          <Card className="max-w-md w-full">
            <CardContent className="flex flex-col items-center text-center py-10 gap-4">
              <div className="w-14 h-14 rounded-full bg-destructive/10 flex items-center justify-center">
                <AlertTriangle className="w-7 h-7 text-destructive" />
              </div>
              <h2 className="text-lg font-semibold">Something went wrong</h2>
              <p className="text-sm text-muted-foreground">
                An unexpected error occurred. Please try reloading the page.
              </p>
              <Button
                onClick={() => {
                  this.setState({ hasError: false });
                  window.location.reload();
                }}
                data-testid="button-error-reload"
              >
                Reload Page
              </Button>
            </CardContent>
          </Card>
        </div>
      );
    }
    return this.props.children;
  }
}

function Router() {
  const { user, isLoading, logoutMutation } = useAuth();
  const { i18n } = useTranslation();
  const [showLoadingScreen, setShowLoadingScreen] = useState(true);
  const [location] = useLocation();
  // Invoicing only drops the main padding once the Invoice Center rail actually renders (flag on).
  const invoiceFeature = useInvoiceCenterFeature(user?.activeCompanyId, user?.id, !!user && isInvoicingPage(location));
  const isRailPage = !!workPage(location) || location.startsWith("/dashboard/communications") || location === "/dashboard/flags" || location === "/dashboard/scheduling" || location === "/dashboard/routes" || location === "/dashboard/estimates" || location === "/dashboard/projects" || location.startsWith("/dashboard/projects/") || location === "/dashboard/bids" || location === "/dashboard/revenue" || snowRailKey(location) !== null || equipmentRailKey(location) !== null || isEstimatesHubPage(location) || (isInvoicingPage(location) && invoiceFeature.enabled);
  const isVisualScopeDraft = /^\/dashboard\/tools\/visual-scope\/[^/]+/.test(location);
  const isCustomerDetail =
    /^\/dashboard\/customers\/[^/]+(\/|$)/.test(location) &&
    !/^\/dashboard\/customers\/map(\/|$)/.test(location) &&
    !/^\/dashboard\/customers\/new(\/|$)/.test(location) &&
    !/^\/dashboard\/customers\/[^/]+\/(setup|edit)(\/|$)/.test(location);

  const prefersReducedMotion = usePrefersReducedMotion();

  const prevIsCustomerDetailRef = useRef(isCustomerDetail);
  const [phantomRailVisible, setPhantomRailVisible] = useState(false);
  const [phantomRailCollapsed, setPhantomRailCollapsed] = useState(false);

  useEffect(() => {
    const wasCustomerDetail = prevIsCustomerDetailRef.current;
    prevIsCustomerDetailRef.current = isCustomerDetail;
    if (wasCustomerDetail && !isCustomerDetail) {
      if (prefersReducedMotion) return;
      setPhantomRailCollapsed(false);
      setPhantomRailVisible(true);
      const collapseFrame = requestAnimationFrame(() => {
        requestAnimationFrame(() => setPhantomRailCollapsed(true));
      });
      const hideTimer = setTimeout(() => setPhantomRailVisible(false), 280);
      return () => {
        cancelAnimationFrame(collapseFrame);
        clearTimeout(hideTimer);
      };
    }
  }, [isCustomerDetail, prefersReducedMotion]);

  useEffect(() => {
    if (user?.language) {
      i18n.changeLanguage(user.language);
    }
  }, [user?.language, i18n]);
  
  const { data: setupStatus, isLoading: setupLoading } = useQuery<{ needsSetup: boolean }>({
    queryKey: ["/api/setup/status"],
    enabled: !user && !isLoading,
    staleTime: 1000 * 60 * 5,
  });

  const isAppLoading = isLoading || (!user && setupLoading);

  useEffect(() => {
    if (!isAppLoading && showLoadingScreen) {
      const timer = setTimeout(() => setShowLoadingScreen(false), 700);
      return () => clearTimeout(timer);
    }
  }, [isAppLoading, showLoadingScreen]);

  if (location === "/legal/eula") return <EulaPage />;
  if (location === "/legal/privacy") return <PrivacyPolicyPage />;

  const allFieldRoles = ["field_manager", "chemical_manager", "field", "irrigation_manager", "shop_manager", "landscape_supervisor"] as const;

  function renderRouteSwitch() {
    if (!user) return null;

    return (
      <Switch>
        <Route path="/login" component={LoginPage} />
        <ProtectedRoute path="/admin" component={SuperAdminHome} superAdminOnly />
        <ProtectedRoute
          path="/dashboard"
          component={Dashboard}
          allowedRoles={["admin", "office", "field", "field_manager", "chemical_manager", "irrigation_manager", "shop_manager", "landscape_supervisor"]}
        />
        <ProtectedRoute
          path="/dashboard/field-customers"
          component={FieldCustomerList}
          allowedRoles={["admin", "office", "field_manager", "chemical_manager", "irrigation_manager", "landscape_supervisor"]}
        />
        <ProtectedRoute
          path="/dashboard/customers/map"
          component={CustomerRouteMap}
          allowedRoles={["admin", "field_manager", "landscape_supervisor", "chemical_manager", "irrigation_manager", "shop_manager"]}
        />
        <ProtectedRoute
          path="/dashboard/customers/by-qb/:qboId"
          component={CustomerByQbo}
          allowedRoles={["admin", "office", "field_manager", "chemical_manager"]}
        />
        <ProtectedRoute path="/dashboard/customers/new" component={CustomerSetupWizard} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/customers/:id/edit" component={CustomerEdit} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/customers/:id/setup" component={CustomerSetupRedirect} allowedRoles={["admin", "office"]} />
        <ProtectedRoute
          path="/dashboard/customers/:id"
          component={CustomerDetail}
          allowedRoles={["admin", "office", "field_manager", "chemical_manager"]}
        />
        <ProtectedRoute
          path="/dashboard/customers"
          component={CustomersList}
          allowedRoles={["admin", "office", "field_manager", "chemical_manager"]}
        />
        <ProtectedRoute path="/dashboard/estimates/builder/:id" component={EstimateBuilder} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/estimates/builder" component={EstimateBuilderList} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/estimates/catalogs/hardscape" component={HardscapeCatalog} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/estimates/catalogs/plants/palettes/:id" component={PlantPaletteRedirect} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/estimates/catalogs/plants/palettes" component={PlantPaletteRedirect} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/estimates/catalogs/plants/matches" component={PlantMatches} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/estimates/catalogs/plants" component={PlantLibrary} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/estimates/catalogs/irrigation" component={IrrigationCatalog} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/estimates/catalogs/services" component={ServicesCatalog} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/estimates/catalogs/equipment-fees" component={EquipmentFeesCatalog} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/estimates/settings/rates" component={LaborRatesPreview} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/estimates/settings/quickbooks" component={QuickBooksSetup} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/estimates" component={EstimatesBoardPage} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/projects/requests/new" component={NewEstimateRequestPage} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/projects/requests/:id" component={TicketDetail} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/projects/jobs/:id" component={TicketDetail} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/projects" component={ProjectCenterPage} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/bids" component={BidsBoardPage} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/invoicing/runs/statements/:id" component={StatementDetailPage} access={canViewBilling} />
        <ProtectedRoute path="/dashboard/invoicing/runs/statements" component={StatementsListPage} access={canViewBilling} />
        <ProtectedRoute path="/dashboard/invoicing/runs/monthly" component={MonthlyContractBillingPage} access={canViewBilling} />
        <ProtectedRoute path="/dashboard/invoicing/quickbooks-review" component={InvoicingQboReviewPage} access={canViewBilling} />
        <ProtectedRoute path="/dashboard/invoicing/reports/revenue-by-trade" component={RevenueByTradePage} access={canViewBilling} />
        <ProtectedRoute path="/dashboard/invoicing/reports/tie-out" component={TieOutPage} access={canViewBilling} />
        <ProtectedRoute path="/dashboard/invoicing/drafts" component={InvoicingDraftsPage} access={canViewBilling} />
        <ProtectedRoute path="/dashboard/invoicing/in-quickbooks" component={InvoicingInQuickBooksPage} access={canViewBilling} />
        <ProtectedRoute path="/dashboard/invoicing/paid" component={InvoicingPaidPage} access={canViewBilling} />
        <Route path="/dashboard/invoicing/projects" component={ProjectsInProgressRedirect} />
        <ProtectedRoute path="/dashboard/invoicing/invoices/:id" component={InvoiceEditorPage} access={canViewBilling} />
        <ProtectedRoute path="/dashboard/invoicing" component={BillingPage} access={canViewBilling} />
        <Route path="/dashboard/billing">
          <QueryPreservingRedirect to="/dashboard/invoicing" />
        </Route>
        <ProtectedRoute path="/dashboard/tickets/new" component={NewTicket} allowedRoles={["admin", "office"]} />
        <ProtectedRoute
          path="/dashboard/tickets/my"
          component={MyTickets}
          access={(viewer) => canViewBilling(viewer) || viewer.activeRole === "crew_supervisor" || allFieldRoles.includes(viewer.activeRole as typeof allFieldRoles[number])}
        />
        <ProtectedRoute
          path="/dashboard/tickets/:id"
          component={TicketDetail}
          access={(viewer) => canViewBilling(viewer) || viewer.activeRole === "crew_supervisor" || allFieldRoles.includes(viewer.activeRole as typeof allFieldRoles[number])}
        />
        <ProtectedRoute path="/dashboard/tickets" component={TicketsList} allowedRoles={["admin", "office"]} />
        <ProtectedRoute
          path="/dashboard/maps"
          component={PropertyMapsPage}
          allowedRoles={["admin", "office", "mapping", "field", "field_manager", "chemical_manager", "irrigation_manager", "landscape_supervisor"]}
        />
        <ProtectedRoute
          path="/dashboard/scheduling"
          component={SchedulingPage}
          allowedRoles={["admin", "office", "field_manager"]}
        />
        <ProtectedRoute
          path="/dashboard/routes"
          component={RoutesPage}
          allowedRoles={["admin", "office", "field_manager", "irrigation_manager"]}
        />
        <Route path="/dashboard/scheduler">
          <QueryPreservingRedirect to="/dashboard/routes" />
        </Route>
        <Route path="/dashboard/schedule">
          <QueryPreservingRedirect to="/dashboard/routes" />
        </Route>
        <ProtectedRoute path="/dashboard/equipment/new" component={NewEquipment} allowedRoles={["admin", "office", "shop_manager"]} />
        {/* Declared before /equipment/:id, which would read "shop" as a unit id. */}
        <ProtectedRoute path="/dashboard/equipment/overview" component={EquipmentOverview} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/equipment/renewals" component={EquipmentRenewals} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/equipment/accounts" component={EquipmentAccounts} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/equipment/replacement" component={EquipmentReplacement} allowedRoles={["admin", "office", "shop_manager"]} />
        <ProtectedRoute path="/dashboard/equipment/costs" component={EquipmentCosts} allowedRoles={["admin", "office", "shop_manager"]} />
        <ProtectedRoute path="/dashboard/equipment/shop" component={ShopBoard} allowedRoles={["admin", "office", "shop_manager"]} />
        <ProtectedRoute path="/dashboard/equipment/jobs/:id" component={ShopJob} allowedRoles={["admin", "office", "shop_manager"]} />
        <ProtectedRoute path="/dashboard/equipment/meter-check" component={MeterCheck} allowedRoles={["admin", "shop_manager"]} />
        <ProtectedRoute path="/dashboard/equipment/parts" component={PartsToGet} allowedRoles={["admin", "shop_manager"]} />
        <ProtectedRoute path="/dashboard/equipment/schedule" component={ServiceSchedule} allowedRoles={["admin", "office", "shop_manager"]} />
        <ProtectedRoute path="/dashboard/equipment/history" component={WorkHistory} allowedRoles={["admin", "office", "shop_manager"]} />
        <ProtectedRoute path="/dashboard/equipment/service-plans" component={ServicePlans} allowedRoles={["admin", "office", "shop_manager"]} />
        <ProtectedRoute
          path="/dashboard/equipment/:id"
          component={EquipmentDetail}
          allowedRoles={["admin", "office", "shop_manager"]}
        />
        <ProtectedRoute
          path="/dashboard/equipment"
          component={EquipmentList}
          allowedRoles={["admin", "office", "shop_manager"]}
        />
        <ProtectedRoute path="/dashboard/equipment-tickets/:id" component={LegacyEquipmentTicketRedirect} allowedRoles={["admin", "office", "shop_manager"]} />
        <ProtectedRoute path="/dashboard/tools/contract-builder" component={ContractBuilderPage} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/tools/proposals/:id/versions/:versionId" component={LegacyProposalRedirect} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/tools/proposals/:id" component={LegacyProposalRedirect} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/tools/proposals" component={LegacyProposalRedirect} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/tools/crew-worksheets/:id/print" component={CrewWorksheetPrint} allowedRoles={["admin", "office", ...allFieldRoles, "crew_supervisor", "mapping"]} />
        <ProtectedRoute path="/dashboard/tools/crew-worksheets/:id" component={CrewWorksheetDraft} allowedRoles={["admin", "office", ...allFieldRoles, "crew_supervisor", "mapping"]} />
        <ProtectedRoute path="/dashboard/tools/crew-worksheets" component={CrewWorksheetMaker} allowedRoles={["admin", "office", ...allFieldRoles, "crew_supervisor", "mapping"]} />
        <ProtectedRoute path="/dashboard/tools/visual-scope/:id" component={VisualScopeDraft} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/tools/visual-scope" component={VisualScopeList} allowedRoles={["admin", "office"]} />
        <Route path="/dashboard/tools/plant-library/palettes/:id" component={PlantPaletteRedirect} />
        <Route path="/dashboard/tools/plant-palette/:id" component={PlantPaletteRedirect} />
        <Route path="/dashboard/tools/plant-library/palettes" component={PlantPaletteRedirect} />
        <Route path="/dashboard/tools/plant-library/matches">
          <QueryPreservingRedirect to="/dashboard/estimates/catalogs/plants/matches" />
        </Route>
        <Route path="/dashboard/tools/plant-library/library">
          <QueryPreservingRedirect to="/dashboard/estimates/catalogs/plants" />
        </Route>
        <Route path="/dashboard/tools/plant-library">
          <QueryPreservingRedirect to="/dashboard/estimates/catalogs/plants" />
        </Route>
        <Route path="/dashboard/tools/plant-matches">
          <QueryPreservingRedirect to="/dashboard/estimates/catalogs/plants/matches" />
        </Route>
        <Route path="/dashboard/tools/plant-palette" component={PlantPaletteRedirect} />
        <ProtectedRoute path="/dashboard/tools" component={ToolsPage} allowedRoles={["admin", "office", ...allFieldRoles, "crew_supervisor", "mapping"]} />
        <ProtectedRoute path="/dashboard/snow/new" component={NewSnowEvent} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/snow/plan" component={SnowPlanPage} allowedRoles={["admin", "office", "field_manager"]} />
        <ProtectedRoute path="/dashboard/snow/teams" component={SnowTeamsPage} allowedRoles={["admin", "office", "field_manager"]} />
        <ProtectedRoute path="/dashboard/snow/people" component={SnowPeoplePage} allowedRoles={["admin", "office", "field_manager"]} />
        <ProtectedRoute path="/dashboard/snow/equipment" component={SnowEquipment} allowedRoles={["admin", "office", "field_manager"]} />
        <ProtectedRoute path="/dashboard/snow/history" component={SnowHistory} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/snow/guide" component={SnowGuide} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/snow/guide/:customerId" component={SnowGuideProperty} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/snow/:eventId/teams/:teamId" component={SnowRunSheet} allowedRoles={["admin", "office", "field_manager"]} />
        <ProtectedRoute
          path="/dashboard/snow/:id"
          component={SnowEventDetail}
          allowedRoles={["admin", "office", "field_manager"]}
        />
        <ProtectedRoute
          path="/dashboard/snow"
          component={SnowEventsList}
          allowedRoles={["admin", "office", "field_manager"]}
        />
        <ProtectedRoute path="/dashboard/contracts/old" component={ContractsOverview} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/contracts/new" component={NewContractPage} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/contracts/customers" component={ActiveCustomersPage} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/contracts/:id" component={ContractPage} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/contracts" component={ContractCenterPage} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/revenue" component={RevenuePage} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/notifications" component={NotificationsPage} allowedRoles={["admin", "office", ...allFieldRoles]} />
        <ProtectedRoute path="/dashboard/mentions" component={MentionsPage} />
        <ProtectedRoute path="/dashboard/flags/:id" component={FlagDetailPage} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/flags" component={FlagsInboxPage} allowedRoles={["admin", "office"]} />
        <ProtectedRoute
          path="/dashboard/campaigns/checklists"
          component={ServiceChecklistsPage}
          allowedRoles={["admin", "office", "field_manager", "chemical_manager"]}
        />
        <ProtectedRoute path="/dashboard/campaigns/generate" component={CampaignGeneratePage} allowedRoles={["admin", "office"]} />
        <ProtectedRoute
          path="/dashboard/campaigns/:id/items/:itemId"
          component={CampaignItemDetail}
          allowedRoles={["admin", "office", "field", "field_manager", "chemical_manager", "irrigation_manager", "landscape_supervisor"]}
        />
        <ProtectedRoute
          path="/dashboard/campaigns/:id"
          component={CampaignDetail}
          allowedRoles={["admin", "office", "field", "field_manager", "chemical_manager", "irrigation_manager", "landscape_supervisor"]}
        />
        <ProtectedRoute
          path="/dashboard/campaigns"
          component={CampaignsList}
          allowedRoles={["admin", "office", "field", "field_manager", "chemical_manager", "irrigation_manager", "landscape_supervisor"]}
        />
        <ProtectedRoute
          path="/dashboard/my-batches"
          component={MyBatchesPage}
          allowedRoles={["admin", "office", "field", "field_manager", "landscape_supervisor"]}
        />
        <ProtectedRoute
          path="/dashboard/seasons/:id"
          component={SeasonDetail}
          allowedRoles={["admin", "office"]}
        />
        <ProtectedRoute
          path="/dashboard/seasons"
          component={SeasonsRedirect}
          access={hasSettingsPages}
        />
        <ProtectedRoute
          path="/dashboard/operations"
          component={OperationsRedirect}
          allowedRoles={["admin", "office", "field_manager", "chemical_manager"]}
        />
        <ProtectedRoute
          path="/dashboard/properties/:id"
          component={PropertyDetail}
          allowedRoles={["admin", "office", "field_manager", "field", "chemical_manager"]}
        />
        <ProtectedRoute path="/dashboard/communications/:tab?" component={CommunicationsCenter} allowedRoles={["admin", "office", "field", "field_manager", "chemical_manager", "irrigation_manager", "shop_manager", "mapping", "landscape_supervisor"]} />
        <ProtectedRoute path="/dashboard/company-documents" component={CompanyDocumentsPage} />
        {/* Settings pages open in the Settings modal; old URLs redirect for anyone with a visible Settings page. */}
        <ProtectedRoute path="/dashboard/settings/shared-mailboxes" component={SettingsRedirect} access={hasSettingsPages} />
        <ProtectedRoute path="/dashboard/settings/mailbox-accounts" component={SettingsRedirect} access={hasSettingsPages} />
        <Route path="/dashboard/settings/my-mailbox">
          {hasSettingsPages(user) ? <SettingsRedirect /> : <Redirect to="/dashboard" replace />}
        </Route>
        <ProtectedRoute path="/dashboard/settings/email-templates" component={SettingsRedirect} access={hasSettingsPages} />
        <ProtectedRoute path="/dashboard/settings/email-wording" component={SettingsRedirect} access={hasSettingsPages} />
        <ProtectedRoute path="/dashboard/settings/notification-templates" component={SettingsRedirect} access={hasSettingsPages} />
        <ProtectedRoute path="/dashboard/settings/qbo-customers" component={SettingsRedirect} access={hasSettingsPages} />
        <ProtectedRoute path="/dashboard/settings/service-calendar" component={SettingsRedirect} access={hasSettingsPages} />
        <ProtectedRoute path="/dashboard/settings/service-timing" component={SettingsRedirect} access={hasSettingsPages} />
        <ProtectedRoute path="/dashboard/settings/crews" component={SettingsRedirect} access={hasSettingsPages} />
        <ProtectedRoute path="/dashboard/settings/subcontractors" component={SettingsRedirect} access={hasSettingsPages} />
        <ProtectedRoute path="/dashboard/reports" component={ReportsPage} allowedRoles={["admin", "office"]} />
        <ProtectedRoute path="/dashboard/users" component={UsersPage} allowedRoles={["admin"]} />
        <ProtectedRoute path="/dashboard/settings" component={SettingsRedirect} access={hasSettingsPages} />
        <ProtectedRoute path="/dashboard/settings/:tab" component={SettingsRedirect} access={hasSettingsPages} />
        <Route path="/access-denied" component={AccessDenied} />
        <Route path="/">
          <DefaultRedirect user={user} />
        </Route>
        <Route>
          <DefaultRedirect user={user} />
        </Route>
      </Switch>
    );
  }

  function renderAuthenticatedApp() {
    if (!user) return null;

    const sidebarStyle = { "--sidebar-width": "16rem" };
    return (
      <BreadcrumbsProvider>
        <SidebarProvider style={sidebarStyle as React.CSSProperties}>
          <div className="flex h-screen w-full">
            <AppSidebar
              userRole={user.activeRole}
              activeTags={user.activeTags}
              companyId={user.activeCompanyId}
              userId={user.id}
              isSuperAdmin={user.isSuperAdminBool}
              userName={user.name}
              onLogout={() => logoutMutation.mutate()}
              isCustomerDetail={isCustomerDetail}
            />
            <SettingsModal />
            <div className="flex min-w-0 flex-col flex-1 overflow-hidden">
              <header className="header-bar flex h-14 shrink-0 items-center gap-2 px-3 sm:px-4 border-b bg-background" data-testid="header-bar">
                <SidebarTrigger data-testid="button-sidebar-toggle" className="shrink-0" />
                <div className="flex min-w-0 flex-1 items-center">
                  <AppBreadcrumb />
                </div>
                <HeaderSearch />
                <div className="flex shrink-0 items-center gap-1">
                  <NotificationsDropdown />
                  <TopbarMenus />
                </div>
              </header>
              <main className={`flex-1 min-h-0 relative ${location === "/dashboard/scheduling" || location === "/dashboard/routes" ? "sb-main" : "overflow-y-auto"} ${isVisualScopeDraft || isCustomerDetail || isRailPage ? "" : "p-6 md:p-8 [--shell-pad:1.5rem] md:[--shell-pad:2rem]"}`}>
                {phantomRailVisible && (
                  <div
                    aria-hidden="true"
                    className="absolute inset-y-0 left-0 bg-rail border-r border-rail-border z-10 pointer-events-none"
                    style={{
                      width: phantomRailCollapsed ? 0 : 200,
                      opacity: phantomRailCollapsed ? 0 : 1,
                      transition: "width 220ms ease-in, opacity 180ms ease-in",
                    }}
                  />
                )}
                <Suspense fallback={<LoadingScreen visible={true} />}>
                  <WorkPageLayout path={location}>{renderRouteSwitch()}</WorkPageLayout>
                </Suspense>
              </main>
            </div>
          </div>
        </SidebarProvider>
      </BreadcrumbsProvider>
    );
  }

  if (isAppLoading || showLoadingScreen) {
    let content: React.ReactNode = null;
    if (!isAppLoading) {
      if (!user) {
        if (setupStatus?.needsSetup) {
          content = (
            <Switch>
              <Route path="/setup" component={SetupPage} />
              <Route>
                <Redirect to="/setup" />
              </Route>
            </Switch>
          );
        } else {
          content = (
            <Switch>
              <Route path="/login" component={LoginPage} />
              <Route path="/legal/eula" component={EulaPage} />
              <Route path="/legal/privacy" component={PrivacyPolicyPage} />
              <Route>
                <LoginRequiredRedirect />
              </Route>
            </Switch>
          );
        }
      } else {
        content = renderAuthenticatedApp();
      }
    }
    return (
      <>
        {content}
        <LoadingScreen visible={isAppLoading} />
      </>
    );
  }

  if (!user) {
    if (setupStatus?.needsSetup) {
      return (
        <Switch>
          <Route path="/setup" component={SetupPage} />
          <Route>
            <Redirect to="/setup" />
          </Route>
        </Switch>
      );
    }
    return (
      <Switch>
        <Route path="/login" component={LoginPage} />
        <Route path="/legal/eula" component={EulaPage} />
        <Route path="/legal/privacy" component={PrivacyPolicyPage} />
        <Route>
          <LoginRequiredRedirect />
        </Route>
      </Switch>
    );
  }

  return renderAuthenticatedApp();
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ErrorBoundary>
          <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
            <AuthProvider>
              <Router />
              <Toaster />
            </AuthProvider>
          </WouterRouter>
        </ErrorBoundary>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
