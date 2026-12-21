/**
 * Shared customer selectability and active/status consistency rules.
 *
 * Winning flag rule:
 * - `customers.active` (`"true" | "false"`) is the primary operational archive flag
 *   used by the Customers directory. When `active` and `status` disagree in a write,
 *   `active` wins (`active === "false"` forces `status: "inactive"`; `active === "true"`
 *   clears `status: "inactive"` to `"active"`).
 * - For read-time selectability on new work (tickets, estimate requests, estimates,
 *   contracts, campaigns, worksheets, invoices, snow stops), BOTH flags must allow work:
 *   `active !== "false"` AND `status !== "inactive"`.
 * - Prospects (`active: "true"`, `status: "prospect"`) remain selectable for new work.
 */

export type CustomerStatusValue = "active" | "prospect" | "inactive";

export interface CustomerActivityFlags {
  active?: "true" | "false" | boolean | string | null;
  status?: CustomerStatusValue | string | null;
}

/** True unless `active` is explicitly false / "false". */
export function isCustomerActiveFlag(active: CustomerActivityFlags["active"]): boolean {
  return active !== "false" && active !== false;
}

/**
 * Shared server + client rule: whether a customer can be picked for new work.
 * Excludes customers with `active === "false"` (primary flag) or `status === "inactive"`.
 * Allows active customers and prospects (`status === "prospect"` with `active === "true"`).
 */
export function isCustomerSelectableForNewWork(
  customer: CustomerActivityFlags | null | undefined,
): boolean {
  if (!customer) return false;
  return isCustomerActiveFlag(customer.active) && customer.status !== "inactive";
}

/**
 * True when `active` and `status` disagree:
 * - `active === "false"` with `status !== "inactive"` (e.g. `active="false", status="active"`), or
 * - `active !== "false"` with `status === "inactive"`.
 */
export function isCustomerFlagMismatch(
  customer: CustomerActivityFlags | null | undefined,
): boolean {
  if (!customer) return false;
  const archived = !isCustomerActiveFlag(customer.active);
  const inactiveStatus = customer.status === "inactive";
  return archived !== inactiveStatus;
}

/**
 * Reconciles `active` and `status` on customer create/update payloads so new writes
 * cannot leave them inconsistent.
 *
 * - If `active` is provided: `active` wins.
 *   - `active: "false"` -> sets `status: "inactive"`.
 *   - `active: "true"` -> if incoming `status === "inactive"` or (no incoming `status`
 *     and existing `before.status === "inactive"`), sets `status: "active"`.
 * - If only `status` is provided:
 *   - `status: "inactive"` -> sets `active: "false"`.
 *   - `status: "active" | "prospect"` -> sets `active: "true"`.
 */
export function reconcileCustomerFlags<T extends Record<string, unknown>>(
  updates: T,
  before?: CustomerActivityFlags,
): T {
  const hasActive = Object.hasOwn(updates, "active") && updates.active !== undefined;
  const hasStatus = Object.hasOwn(updates, "status") && updates.status !== undefined;
  if (!hasActive && !hasStatus) return updates;

  const next: Record<string, unknown> = { ...updates };
  if (hasActive) {
    const activeTrue = isCustomerActiveFlag(updates.active as CustomerActivityFlags["active"]);
    if (!activeTrue) {
      next.active = "false";
      next.status = "inactive";
    } else {
      next.active = "true";
      const effectiveStatus = hasStatus ? updates.status : before?.status;
      if (effectiveStatus === "inactive") {
        next.status = "active";
      }
    }
  } else if (hasStatus) {
    if (updates.status === "inactive") {
      next.active = "false";
    } else if (updates.status === "active" || updates.status === "prospect") {
      next.active = "true";
    }
  }
  return next as T;
}
