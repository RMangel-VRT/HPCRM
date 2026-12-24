/** Browser-safe shapes, access and text rules for the header search. No database imports. */
import { accessRole } from "./accessRole";
export const SEARCH_TYPES = ["customer", "ticket", "contract", "estimate", "invoice"] as const;
export type SearchType = typeof SEARCH_TYPES[number];

export const SEARCH_MIN = 2;
export const SEARCH_MAX = 100;
export const RECENT_MAX = 8;

export interface SearchItem {
  type: SearchType;
  id: string;
  title: string;
  subtitle: string | null;
  /** A stable key the client translates; a ticket's is the company's own status name. */
  status: string | null;
  href: string;
  access?: "full" | "map";
  /** Contracts only: the season's service line, translated by the client. */
  line?: "landscape" | "snow" | "both";
}
export interface SearchGroup { type: SearchType; hasMore: boolean; items: SearchItem[] }

export interface CustomerPreview {
  id: string;
  access: "full" | "map";
  name: string;
  address: string;
  status?: string;
  isParent?: boolean;
  contact?: { name: string; phone: string | null; manager: boolean } | null;
  gateCode?: string | null;
  contract?: Array<{ label: string; line: "landscape" | "snow" | "both"; state: string }>;
  openTickets?: number;
  /** Admin and office only. */
  lastContact?: { at: string; person: string | null } | null;
  /** Fields whose read failed; never to be shown as "none". */
  unavailable?: Array<"contract" | "lastContact">;
}

/** The digits to look for when a query reads as a phone number, else null. */
export function phoneQueryDigits(q: string): string | null {
  if (/\p{L}/u.test(q)) return null;
  const digits = q.replace(/\D/g, "");
  if (digits.length < 4) return null;
  return digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
}

/** Who may find what. The server enforces it; the header uses it only to offer filters. */
export interface SearchAccess {
  customers: "full" | "map" | null;
  tickets: "all" | "assigned" | null;
  contracts: boolean;
  estimates: boolean;
  invoices: boolean;
  /** Admin and office: billing phone numbers and last contact. */
  office: boolean;
}

const FULL_CUSTOMER = ["admin", "office", "field_manager", "chemical_manager"];
const MAP_CUSTOMER = ["field", "irrigation_manager", "landscape_supervisor", "mapping"];
const ASSIGNED_TICKETS = ["field", "field_manager", "chemical_manager", "irrigation_manager", "shop_manager", "landscape_supervisor", "crew_supervisor"];

export function searchAccessFor(activeRole: string, billing: boolean, invoiceCenterEnabled: boolean): SearchAccess {
  const role: string = accessRole(activeRole);
  const office = role === "admin" || role === "office";
  return {
    customers: FULL_CUSTOMER.includes(role) ? "full" : MAP_CUSTOMER.includes(role) ? "map" : null,
    tickets: office ? "all" : ASSIGNED_TICKETS.includes(role) ? "assigned" : null,
    contracts: office,
    estimates: office,
    invoices: invoiceCenterEnabled && billing,
    office,
  };
}

export function mayFind(access: SearchAccess, type: SearchType): boolean {
  return { customer: !!access.customers, ticket: !!access.tickets, contract: access.contracts,
    estimate: access.estimates, invoice: access.invoices }[type];
}
