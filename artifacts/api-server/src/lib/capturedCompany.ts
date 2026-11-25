import type { Request, Response } from "express";

/** A captured company is an expectation, never permission to choose another tenant. */
export function matchesCapturedCompany(req: Request, res: Response, activeCompanyId: string): boolean {
  const expected = req.get("X-Company-Id");
  if (expected && expected !== activeCompanyId) {
    res.status(409).json({ message: "Active company changed. Reload and try again." });
    return false;
  }
  return true;
}
