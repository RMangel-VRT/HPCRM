import { Router } from "express";
import type { UserWithContext } from "../auth";
import { listRevenueGrid } from "../services/qboItems";
import { logger } from "../lib/logger";

const router = Router();

/** Any signed-in company user can read active posting cells and linked QuickBooks item display names (no QBO IDs/tokens). */
router.get("/", async (req, res) => {
  if (!req.isAuthenticated?.()) { res.status(401).json({ message: "Not authenticated" }); return; }
  const user = req.user as UserWithContext | undefined;
  if (!user?.activeCompanyId) { res.status(403).json({ message: "No active company" }); return; }
  const requested = req.get("X-Company-Id");
  if (requested && requested !== user.activeCompanyId) {
    res.status(409).json({ message: "Active company changed. Reload before continuing." }); return;
  }
  try {
    const items = await listRevenueGrid(user.activeCompanyId);
    res.json({ items });
  } catch (err) {
    logger.error({ err }, "Failed to load revenue grid");
    res.status(500).json({ message: "Failed to load revenue grid" });
  }
});

export default router;
