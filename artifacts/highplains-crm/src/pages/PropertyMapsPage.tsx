import { useState, useRef, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useSearch } from "wouter";
import type { Customer, CustomerMapLayer } from "@shared/schema";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Search, MapPin, Layers, ChevronLeft, Map, Pencil } from "lucide-react";
import LayerMapViewer from "@/components/LayerMapViewer";
import { canEditMapLayers } from "@/components/maps/MapLayerUploadDialog";
import MapLayerUploadPanel from "@/components/maps/MapLayerUploadPanel";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { useCustomerScope } from "@/lib/customerScope";

interface CustomerWithLayers extends Customer {
  layerCount?: number;
}

type ManagerTab = "view" | "edit";

function CustomerMapManager({ customerId, customerName, initialTab = "view", onClose }: {
  customerId: string; customerName: string; initialTab?: ManagerTab; onClose: () => void;
}) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const scope = useCustomerScope();
  // Shared map-layer allow-list (admin, office, mapping): editors get the View / Edit Layers tabs.
  const isEditor = canEditMapLayers(user?.accessRole);
  const [activeTab, setActiveTab] = useState<ManagerTab>(isEditor && initialTab === "edit" ? "edit" : "view");

  const { data: mapLayers = [], isLoading } = useQuery<CustomerMapLayer[]>({
    queryKey: ["/api/customers", customerId, "map-layers", ...scope.scope],
    enabled: isEditor && scope.enabled,
    queryFn: ({ signal }) => scope.getJson<CustomerMapLayer[]>(`/api/customers/${customerId}/map-layers`, signal),
  });

  // Non-editors keep the full-screen read-only viewer (no tabs, no edit).
  if (!isEditor) {
    return (
      <div className="absolute inset-0 z-40 bg-background">
        <LayerMapViewer
          customerId={customerId}
          fullScreen={true}
          contained
          onClose={onClose}
        />
      </div>
    );
  }

  return (
    <div className="absolute inset-0 z-40 bg-background flex flex-col">
      <div className="flex items-center justify-between p-4 border-b gap-2">
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label={t("common.back")}
            data-testid="button-back-to-list"
          >
            <ChevronLeft className="w-5 h-5" />
          </Button>
          <div>
            <h1 className="text-lg font-semibold" data-testid="text-customer-name">{customerName}</h1>
            <p className="text-sm text-muted-foreground">{t("propertyMaps.title")}</p>
          </div>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as ManagerTab)} className="flex-1 flex flex-col">
        <div className="border-b px-4">
          <TabsList className="h-12">
            <TabsTrigger value="view" className="gap-2" data-testid="tab-view-map">
              <Map className="w-4 h-4" />
              {t("propertyMaps.viewMap")}
            </TabsTrigger>
            <TabsTrigger value="edit" className="gap-2" data-testid="tab-edit-layers">
              <Pencil className="w-4 h-4" />
              {t("propertyMaps.editLayers")}
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="view" className="flex-1 m-0 relative h-[60vh] min-h-[420px] sm:h-[70vh]">
          <LayerMapViewer
            customerId={customerId}
            fullScreen={false}
            isVisible={activeTab === "view"}
          />
        </TabsContent>

        <TabsContent value="edit" className="flex-1 m-0 overflow-auto p-4">
          <div className="max-w-3xl mx-auto space-y-6">
            <div>
              <h3 className="text-lg font-semibold">{t("propertyMaps.layersHeading")}</h3>
              <p className="text-sm text-muted-foreground">{t("propertyMaps.description")}</p>
            </div>
            {isLoading ? (
              <div className="space-y-4">
                <Skeleton className="h-40 w-full" />
                <Skeleton className="h-40 w-full" />
              </div>
            ) : (
              <MapLayerUploadPanel customerId={customerId} customerName={customerName} layers={mapLayers} />
            )}
          </div>
        </TabsContent>
      </Tabs>

    </div>
  );
}

export default function PropertyMapsPage() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const scope = useCustomerScope();
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerWithLayers | null>(null);
  const [initialTab, setInitialTab] = useState<ManagerTab>("view");
  const searchString = useSearch();
  const [location, navigate] = useLocation();
  /** The deep link already acted on; a different one (header search, while this page is open) is acted on again. */
  const handledLink = useRef<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const { data: customersResp, isLoading } = useQuery<{ customers: CustomerWithLayers[]; total: number }>({
    queryKey: ["/api/customers"],
  });
  const customers = customersResp?.customers ?? [];

  // Deep link: ?customerId=<id>[&tab=edit]. Runs once per link; customers outside the loaded list are fetched by id.
  useEffect(() => {
    if (isLoading) return;
    const params = new URLSearchParams(searchString);
    const customerId = params.get("customerId");
    if (!customerId) { handledLink.current = null; return; }
    const tab: ManagerTab = params.get("tab") === "edit" ? "edit" : "view";
    const link = `${customerId}|${tab}`;
    if (handledLink.current === link) return;
    handledLink.current = link;
    const match = customers.find((c) => c.id === customerId);
    if (match) {
      setInitialTab(tab);
      setSelectedCustomer(match);
      return;
    }
    // Not tied to effect cleanup: the list reference changes on re-render and would drop the answer.
    scope.request("GET", `/api/customers/${encodeURIComponent(customerId)}`)
      .then((res) => res.json() as Promise<CustomerWithLayers>)
      .then((customer) => {
        // A later link, a list pick or Close supersedes this answer.
        if (!mounted.current || handledLink.current !== link) return;
        setInitialTab(tab);
        setSelectedCustomer(customer);
      })
      .catch((error: unknown) => {
        if (!mounted.current || handledLink.current !== link) return;
        const notFound = error instanceof Error && error.message.startsWith("404:");
        toast({ title: t(notFound ? "propertyMaps.propertyNotFound" : "propertyMaps.propertyLoadFailed"), variant: "destructive" });
      });
  }, [customers, isLoading, searchString]);

  const getFullAddress = (c: CustomerWithLayers) => 
    `${c.street}, ${c.city}, ${c.state} ${c.zip}`;

  const filteredCustomers = customers
    .filter((customer) => {
      if (customer.active !== "true") return false;
      const searchLower = searchTerm.toLowerCase();
      return customer.name.toLowerCase().includes(searchLower) ||
        customer.street.toLowerCase().includes(searchLower) ||
        customer.city.toLowerCase().includes(searchLower);
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  if (selectedCustomer) {
    return (
      <CustomerMapManager
        key={`${selectedCustomer.id}|${initialTab}`}
        customerId={selectedCustomer.id}
        customerName={selectedCustomer.name}
        initialTab={initialTab}
        onClose={() => {
          setSelectedCustomer(null);
          // Drop the link so that asking for the same customer again reopens the map.
          if (new URLSearchParams(searchString).has("customerId")) navigate(location, { replace: true });
        }}
      />
    );
  }

  return (
    <div className="space-y-4 max-w-2xl mx-auto">
      <div>
        <h1 className="text-2xl font-bold">Property Maps</h1>
        <p className="text-sm text-muted-foreground">
          View and manage service zones and routes for customer properties
        </p>
      </div>

      <div className="relative">
        <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          data-testid="input-search-property"
          placeholder="Search by customer name or address..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          className="pl-10"
        />
      </div>

      {isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} className="h-20 w-full" />
          ))}
        </div>
      ) : filteredCustomers.length === 0 ? (
        <Card>
          <CardContent className="text-center py-8">
            <MapPin className="w-12 h-12 mx-auto text-muted-foreground mb-2" />
            <p className="text-muted-foreground">
              {searchTerm ? "No properties match your search" : "No customers found"}
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {filteredCustomers.map((customer) => (
            <Card
              key={customer.id}
              className="hover-elevate cursor-pointer"
              data-testid={`card-customer-map-${customer.id}`}
              onClick={() => setSelectedCustomer(customer)}
            >
              <CardContent className="p-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="flex-shrink-0 w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
                      <MapPin className="w-5 h-5 text-primary" />
                    </div>
                    <div className="min-w-0">
                      <p className="font-medium truncate" data-testid={`text-customer-name-${customer.id}`}>
                        {customer.name}
                      </p>
                      <p className="text-sm text-muted-foreground truncate">
                        {getFullAddress(customer)}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <Badge variant="secondary" className="flex items-center gap-1">
                      <Layers className="w-3 h-3" />
                      <span>Layers</span>
                    </Badge>
                    <Pencil className="w-4 h-4 text-muted-foreground" />
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
