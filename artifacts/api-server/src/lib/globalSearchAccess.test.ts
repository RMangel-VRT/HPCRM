import { describe, expect, it } from "vitest";
import { SEARCH_TYPES, phoneQueryDigits } from "../../../../lib/db/src/globalSearch";
import { ROLE_VALUES, type Role } from "../../../../lib/db/src/accessRole";
import { mayFind, searchAccess } from "./globalSearchAccess";

const all = ["customer", "ticket", "contract", "estimate", "invoice"];
const EXPECTED: Record<Role, [types: string[], customers: "full" | "map" | null, tickets: "all" | "assigned" | null]> = {
  admin: [all, "full", "all"],
  account_manager: [all, "full", "all"],
  office: [all, "full", "all"],
  field_manager: [["customer", "ticket"], "full", "assigned"],
  chemical_manager: [["customer", "ticket"], "full", "assigned"],
  field: [["customer", "ticket"], "map", "assigned"],
  irrigation_manager: [["customer", "ticket"], "map", "assigned"],
  landscape_supervisor: [["customer", "ticket"], "map", "assigned"],
  mapping: [["customer"], "map", null],
  shop_manager: [["ticket"], null, "assigned"],
  crew_supervisor: [["ticket"], null, "assigned"],
};
const user = (activeRole: Role, activeTags: string[] = []) => ({ activeRole, activeTags }) as never;

describe("header search access rules", () => {
  it.each(ROLE_VALUES)("%s", role => {
    const access = searchAccess(user(role), true);
    const [types, customers, tickets] = EXPECTED[role];
    expect(SEARCH_TYPES.filter(type => mayFind(access, type))).toEqual(types);
    expect(access).toMatchObject({ customers, tickets, office: types === all });
  });
  it("adds invoices, and nothing else, for the billing tag", () => {
    const access = searchAccess(user("field", ["billing"]), true);
    expect(SEARCH_TYPES.filter(type => mayFind(access, type))).toEqual(["customer", "ticket", "invoice"]);
  });
  it("gives nobody invoices with Invoice Center off", () => {
    for (const role of ROLE_VALUES) expect(searchAccess(user(role, ["billing"]), false).invoices).toBe(false);
  });
  it("reads phone numbers from digits only", () => {
    for (const q of ["(303) 555-0142", "303.555.0142", "1-303-555-0142"]) expect(phoneQueryDigits(q)).toBe("3035550142");
    expect(phoneQueryDigits("5550142")).toBe("5550142");
    for (const q of ["012", "MA-987601", "12 Main"]) expect(phoneQueryDigits(q)).toBeNull();
  });
});
