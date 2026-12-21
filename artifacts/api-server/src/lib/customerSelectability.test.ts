import { describe, expect, it } from "vitest";
import {
  isCustomerActiveFlag,
  isCustomerFlagMismatch,
  isCustomerSelectableForNewWork,
  reconcileCustomerFlags,
} from "../../../../lib/db/src/customerSelectability";

describe("customer selectability and active/status consistency", () => {
  it("recognizes active, prospect, inactive, and mismatched customers", () => {
    expect(isCustomerActiveFlag("true")).toBe(true);
    expect(isCustomerActiveFlag("false")).toBe(false);
    expect(isCustomerActiveFlag(null)).toBe(true);

    // Active customer -> selectable
    expect(isCustomerSelectableForNewWork({ active: "true", status: "active" })).toBe(true);
    expect(isCustomerFlagMismatch({ active: "true", status: "active" })).toBe(false);

    // Active prospect -> selectable
    expect(isCustomerSelectableForNewWork({ active: "true", status: "prospect" })).toBe(true);
    expect(isCustomerFlagMismatch({ active: "true", status: "prospect" })).toBe(false);

    // Consistent inactive -> not selectable, no mismatch
    expect(isCustomerSelectableForNewWork({ active: "false", status: "inactive" })).toBe(false);
    expect(isCustomerFlagMismatch({ active: "false", status: "inactive" })).toBe(false);

    // Production mismatch cases (e.g. Vistas HOA Montbello, O'Reilly): active="false", status="active"
    expect(isCustomerSelectableForNewWork({ active: "false", status: "active" })).toBe(false);
    expect(isCustomerFlagMismatch({ active: "false", status: "active" })).toBe(true);

    // Reverse mismatch: active="true", status="inactive"
    expect(isCustomerSelectableForNewWork({ active: "true", status: "inactive" })).toBe(false);
    expect(isCustomerFlagMismatch({ active: "true", status: "inactive" })).toBe(true);

    expect(isCustomerSelectableForNewWork(null)).toBe(false);
    expect(isCustomerFlagMismatch(undefined)).toBe(false);
  });

  it("reconciles writes so active and status stay consistent (active wins on conflict)", () => {
    // Deactivating via active="false" also sets status="inactive"
    expect(reconcileCustomerFlags({ active: "false" })).toEqual({ active: "false", status: "inactive" });
    expect(reconcileCustomerFlags({ active: "false", status: "active" })).toEqual({ active: "false", status: "inactive" });

    // Reactivating via active="true" clears inactive status to active
    expect(reconcileCustomerFlags({ active: "true" }, { active: "false", status: "inactive" })).toEqual({
      active: "true",
      status: "active",
    });
    expect(reconcileCustomerFlags({ active: "true", status: "inactive" })).toEqual({
      active: "true",
      status: "active",
    });

    // Reactivating a prospect preserves prospect status
    expect(reconcileCustomerFlags({ active: "true", status: "prospect" })).toEqual({
      active: "true",
      status: "prospect",
    });

    // Status-only writes keep active aligned
    expect(reconcileCustomerFlags({ status: "inactive" })).toEqual({ active: "false", status: "inactive" });
    expect(reconcileCustomerFlags({ status: "active" })).toEqual({ active: "true", status: "active" });
    expect(reconcileCustomerFlags({ status: "prospect" })).toEqual({ active: "true", status: "prospect" });

    // Unrelated updates stay untouched
    expect(reconcileCustomerFlags({ name: "Oak Ridge" })).toEqual({ name: "Oak Ridge" });
  });
});
