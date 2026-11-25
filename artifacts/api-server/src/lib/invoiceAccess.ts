import type { RequestHandler } from "express";
import type { UserWithContext } from "../auth";
import { canSeeBilling } from "./billing";
import { matchesCapturedCompany } from "./capturedCompany";

/** Company header is an expectation, never authorization. Run before the flag. */
export const invoiceAccess: RequestHandler = (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  if (!req.isAuthenticated?.()) { res.status(401).json({ message: "Not authenticated" }); return; }
  const user = req.user as UserWithContext;
  if (!user.activeCompanyId || !canSeeBilling(user)) {
    res.status(403).json({ message: "Access denied" }); return;
  }
  if (!matchesCapturedCompany(req, res, user.activeCompanyId)) return;
  next();
};
