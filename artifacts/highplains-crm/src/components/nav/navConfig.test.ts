import { describe, expect, it } from "vitest";
import { getNavForUser, navigationIcon, navItemIsActive, type NavRole, type NavUser } from "./navConfig";
import { FolderKanban, Gavel, UserCheck, ClipboardList } from "lucide-react";
import { defaultRedirectPath, loginLandingPath } from "@/lib/landing";

const summer = new Date("2026-07-01T12:00:00Z");
it("uses distinct Bids and Project Center identities and the personal, not all-tickets, glyph", () => {
  expect(navigationIcon("bids")).toBe(Gavel);
  expect(navigationIcon("projects")).toBe(FolderKanban);
  expect(() => navigationIcon("estimates")).toThrow();
  expect(navigationIcon("myTickets")).toBe(UserCheck);
  expect(navigationIcon("tickets")).toBe(ClipboardList);
  for (const item of getNavForUser({ activeRole: "admin" }).flatMap(g => g.items)) {
    expect(navigationIcon(item.key)).toBe(item.icon);
  }
});
const keys = (user: NavUser, now = summer) => getNavForUser(user, now).flatMap(g => g.items.map(i => i.key));
const roleRows: [NavRole, string[]][] = [
  ["admin", ["dashboard", "mentions", "flags", "tickets", "scheduling", "routes", "campaigns", "equipment", "snow", "customers", "contracts", "maps", "inbox", "projects", "bids", "billing", "revenue", "reports", "companyDocuments", "settings", "team"]],
  ["office", ["dashboard", "mentions", "flags", "tickets", "scheduling", "routes", "campaigns", "equipment", "snow", "customers", "contracts", "maps", "inbox", "projects", "bids", "billing", "revenue", "reports", "companyDocuments", "settings"]],
  ["field_manager", ["dashboard", "mentions", "tickets", "scheduling", "routes", "campaigns", "snow", "customers", "maps", "companyDocuments", "settings"]],
  ["chemical_manager", ["dashboard", "mentions", "tickets", "campaigns", "customers", "maps", "companyDocuments", "settings"]],
  ["irrigation_manager", ["dashboard", "mentions", "tickets", "routes", "campaigns", "customers", "maps", "companyDocuments", "settings"]],
  ["shop_manager", ["dashboard", "mentions", "tickets", "equipment", "maps", "companyDocuments"]],
  ["landscape_supervisor", ["dashboard", "mentions", "tickets", "customers", "maps", "companyDocuments", "settings"]],
  ["crew_supervisor", ["mentions", "tickets", "companyDocuments"]],
  ["field", ["dashboard", "mentions", "tickets", "maps", "companyDocuments"]],
  ["mapping", ["mentions", "maps", "companyDocuments"]],
];
const matrixRows = [
  ...roleRows.map(([activeRole, expected]) => ({ name: activeRole, user: { activeRole } as NavUser, expected })),
  { name: "super_admin", user: { activeRole: "admin", isSuperAdminBool: true } as NavUser, expected: ["adminHome", "mentions", "myTickets", "billing"] },
];

// Deliberately independent of App imports: route permissions are the constraint,
// not a second implementation generated from the same navigation config.
const AO: NavRole[] = ["admin", "office"];
const field: NavRole[] = ["field_manager", "chemical_manager", "field", "irrigation_manager", "shop_manager", "landscape_supervisor"];
const routeRoles: Record<string, NavRole[]> = {
  "/dashboard": [...AO, ...field],
  "/dashboard/mentions": [...AO, ...field, "crew_supervisor", "mapping"],
  "/dashboard/estimates": AO,
  "/dashboard/projects": AO,
  "/dashboard/bids": AO,
  "/dashboard/communications": [...AO, ...field, "mapping"],
  "/dashboard/flags": AO,
  "/dashboard/tickets": AO,
  "/dashboard/tickets/my": [...AO, ...field, "crew_supervisor"],
  "/dashboard/my-batches": [...AO, "field", "field_manager", "landscape_supervisor"],
  "/dashboard/scheduling": [...AO, "field_manager"],
  "/dashboard/routes": [...AO, "field_manager", "irrigation_manager"],
  "/dashboard/campaigns": [...AO, "field", "field_manager", "chemical_manager", "irrigation_manager", "landscape_supervisor"],
  "/dashboard/equipment": [...AO, "shop_manager"],
  "/dashboard/snow": [...AO, "field_manager"],
  "/dashboard/customers": [...AO, "field_manager", "chemical_manager"],
  "/dashboard/field-customers": [...AO, "field_manager", "chemical_manager", "irrigation_manager", "landscape_supervisor"],
  "/dashboard/contracts": AO,
  "/dashboard/maps": [...AO, "mapping", "field", "field_manager", "chemical_manager", "irrigation_manager", "landscape_supervisor"],
  "/dashboard/customers/map": ["admin", "field_manager", "landscape_supervisor", "chemical_manager", "irrigation_manager", "shop_manager"],
  "/dashboard/invoicing": AO,
  "/dashboard/revenue": AO,
  "/dashboard/reports": AO,
  // Settings S2: anyone with at least one visible Settings page.
  "/dashboard/settings": [...AO, "field_manager", "chemical_manager", "irrigation_manager", "landscape_supervisor"],
  "/dashboard/users": ["admin"],
  "/dashboard/company-documents": [...AO, ...field, "crew_supervisor", "mapping"],
};

describe("Routes is the sole recurring schedule", () => {
  it.each(roleRows)("%s has no legacy navigation", (activeRole) => {
    expect(keys({ activeRole })).not.toContain("planner");
  });
  it("gives irrigation managers Routes but not the visit board", () => {
    expect(keys({ activeRole: "irrigation_manager" })).toContain("routes");
    expect(keys({ activeRole: "irrigation_manager" })).not.toContain("scheduling");
  });
});

describe("approved ordered sidebar matrix", () => {
  it.each(matrixRows)("$name has exactly the approved ordered keys and permitted destinations", ({ user, expected }) => {
    expect(keys(user)).toEqual(expected);
    for (const item of getNavForUser(user, summer).flatMap(g => g.items)) {
      if (user.isSuperAdminBool && item.path === "/admin") continue;
      const route = Object.keys(routeRoles).sort((a, b) => b.length - a.length)
        .find(path => item.path === path || item.path.startsWith(path + "/"))!;
      expect(routeRoles[route], item.key).toContain(user.activeRole);
    }
  });
  it.each([
    ["admin", [], true], ["admin", ["billing"], true],
    ["office", [], true], ["office", ["billing"], false],
    ["field_manager", ["billing"], false],
  ] as [NavRole, string[], boolean][])("billing sidebar %s tags=%j visible=%s", (activeRole, activeTags, visible) => {
    expect(keys({ activeRole, activeTags }).includes("billing")).toBe(visible);
  });
  it("super admin retains existing entries and gains Mentions", () => {
    expect(keys({ activeRole: "admin", isSuperAdminBool: true })).toEqual(["adminHome", "mentions", "myTickets", "billing"]);
    expect(keys({ activeRole: "office", activeTags: ["billing"], isSuperAdminBool: true })).toEqual(["adminHome", "mentions"]);
  });
  it.each([
    // Denver is still UTC-6 until 08:00Z on this date. The supplied
    // 06:30Z=Oct31 example was off by one hour; use real Colorado dates.
    ["2026-11-01T05:30:00Z", "last"],
    ["2026-11-01T06:30:00Z", "first"],
    ["2026-11-01T07:30:00Z", "first"],
  ])("Colorado winter boundary %s puts Snow %s regardless of process TZ", (instant, position) => {
    const work = getNavForUser({ activeRole: "admin" }, new Date(instant)).find(g => g.key === "work")!.items;
    expect(position === "first" ? work[0].key : work.at(-1)!.key).toBe("snow");
  });
  it("opens Conversations at the retained route and keeps the Unsorted badge", () => {
    const items = getNavForUser({ activeRole: "admin" }).flatMap(g => g.items);
    expect(items.find(i => i.key === "inbox")).toMatchObject({
      href: "/dashboard/communications", badge: "unsorted", labelKey: "nav.threads",
    });
    expect(items.filter(i => i.badge).map(i => i.badge).sort()).toEqual(["billing", "companyDocuments", "flags", "mentions", "scheduling", "unsorted"]);
    expect(getNavForUser({ activeRole: "landscape_supervisor" }).flatMap(g => g.items).find(i => i.key === "tickets")?.labelKey).toBe("nav.myWork");
    expect(getNavForUser({ activeRole: "mapping" }).flatMap(g => g.items).find(i => i.key === "maps")?.labelKey).toBe("nav.customerMaps");
  });
  it.each(roleRows)("login and default landing for %s are permitted", (activeRole) => {
    expect(routeRoles[defaultRedirectPath({ activeRole })]).toContain(activeRole);
    expect(routeRoles[loginLandingPath({ activeRole })]).toContain(activeRole);
  });
  it("crew supervisor has a working My Tickets landing", () => {
    expect(defaultRedirectPath({ activeRole: "crew_supervisor" })).toBe("/dashboard/tickets/my");
  });
  it("billing-tagged mapping can reach Mine without broadening ordinary mapping access", () => {
    // The billing tag also shows Settings (Documents, Email wording, QuickBooks customers view-only).
    expect(keys({ activeRole: "mapping", activeTags: ["billing"] })).toEqual(["mentions", "tickets", "maps", "companyDocuments", "settings"]);
    expect(keys({ activeRole: "mapping" })).toEqual(["mentions", "maps", "companyDocuments"]);
  });
  it.each([
    ["/dashboard/invoicing", "billing"], ["/dashboard/estimates", "projects"], ["/dashboard/bids", "bids"],
    ["/dashboard/projects", "projects"], ["/dashboard/estimates/builder/x", "projects"],
    ["/dashboard/tickets/my", "tickets"], ["/dashboard/my-batches", "tickets"],
    ["/dashboard/tickets", "tickets"], ["/dashboard/tickets/ticket-id", "tickets"],
    ["/dashboard/maps", "maps"], ["/dashboard/customers/map", "maps"],
    ["/dashboard/customers/customer-id", "customers"],
    ["/dashboard/mentions", "mentions"],
  ])("%s activates only %s", (path, key) => {
    const active = getNavForUser({ activeRole: "admin" }, summer).flatMap(group => group.items)
      .filter(item => navItemIsActive(item, path)).map(item => item.key);
    expect(active).toEqual([key]);
  });
  it.each(roleRows)("Tickets and Maps have role-safe destinations and shared active matches for %s", activeRole => {
    const items = getNavForUser({ activeRole }, summer).flatMap(group => group.items);
    const tickets = items.find(item => item.key === "tickets");
    if (tickets) {
      expect(tickets.href).toBe("/dashboard/tickets/my");
      expect(tickets.activeMatch).toEqual(["/dashboard/tickets", "/dashboard/my-batches"]);
    }
    const maps = items.find(item => item.key === "maps");
    if (maps) {
      expect(maps.href).toBe(activeRole === "shop_manager" ? "/dashboard/customers/map" : "/dashboard/maps");
      expect(maps.activeMatch).toEqual(["/dashboard/maps", "/dashboard/customers/map"]);
    }
  });
});

describe("CQ4 QuickBooks review secondary badge", () => {
  it("Invoicing keeps billing badge and adds independent qboReview; tickets carries the alternate", async () => {
    const { getNavForUser: nav } = await import("./navConfig");
    const flat = (u: Parameters<typeof nav>[0]) => nav(u).flatMap(g => g.items);
    const admin = flat({ activeRole: "admin", activeTags: [] }).find(i => i.key === "billing")!;
    expect(admin).toMatchObject({ badge: "billing", secondaryBadge: "qboReview" });
    const tagged = flat({ activeRole: "office", activeTags: ["billing"] });
    expect(tagged.some(i => i.key === "billing")).toBe(false);
    expect(tagged.find(i => i.key === "tickets")?.secondaryBadge).toBe("qboReview");
  });
});

describe("PC2 Project Center sidebar item", () => {
  it.each(roleRows)("%s sees Project Center only when admin or office", (activeRole) => {
    expect(keys({ activeRole }).includes("projects")).toBe(activeRole === "admin" || activeRole === "office");
    expect(keys({ activeRole })).not.toContain("estimates");
  });
  it("sits first in Business with the Project Center label and both active families", () => {
    const business = getNavForUser({ activeRole: "office" }, summer).find(g => g.key === "business")!;
    expect(business.items[0]).toMatchObject({
      key: "projects", labelKey: "nav.projectCenter", href: "/dashboard/projects",
      activeMatch: ["/dashboard/projects", "/dashboard/estimates"],
    });
    expect(business.items[1].key).toBe("bids");
  });
});
