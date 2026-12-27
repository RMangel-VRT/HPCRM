import { pool } from "@workspace/db";
import { checkSchemaDrift, formatDriftReport } from "@workspace/db/check-drift";
import app from "./app";
import { logger } from "./lib/logger";
import { COMPANY_TIME_ZONE } from "./lib/companyDay";
import { registerRoutes } from "./routes/routes";
import { requeueInterruptedBackfills } from "./services/mailboxBackfillService";
import { startSyncWorker } from "./services/emailSyncService";
import { startPlantSyncScheduler } from "./lib/plantSync";
import { startRouteScheduler, stopRouteScheduler } from "./lib/routeScheduler";
import { startPlantEnrichmentScheduler } from "./lib/plantEnrichment";
import { startQboProactiveRefresh } from "./services/qboClient";
import { startQboCustomerSync } from "./services/qboCustomerSync";
import { startInvoicePaymentSync } from "./services/invoicePayments";
import { startContractNonRenewalSweep } from "./lib/contractNonRenewalSweep";
import { startContractQuestionSweep } from "./lib/contractQuestionFlags";
import { startCompanyDocumentExpirySweep } from "./lib/companyDocumentExpiryFlags";
import { startEquipmentRegistrationSweep } from "./lib/equipmentRegistrationFlags";
import { startCampaignMembershipSweep } from "./lib/campaignMembership";

async function warnIfSchemaDrift(): Promise<void> {
  try {
    const report = await checkSchemaDrift(pool);
    const formatted = formatDriftReport(report);
    if (formatted) {
      logger.warn({ drift: report }, formatted);
    }
  } catch (err) {
    logger.warn({ err }, "Schema drift check failed; continuing boot");
  }
}

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

// Note: production schema (including Postgres extensions) is NOT this
// process's responsibility. Replit's Publish flow diffs the dev schema
// against prod and applies it; per the `database` skill, the application
// must NOT do startup-time DDL or self-heal production. Required
// extensions (currently just pg_trgm for the customers trigram index)
// must be installed once per database via Replit's production DB tools
// or, in dev, by running migration 0014_ensure_pg_trgm.sql.
registerRoutes(app)
  .then((server) => {
    server.listen(port, () => {
      logger.info({ port }, "Server listening");
      logger.info(`[companyDay] host timezone=${Intl.DateTimeFormat().resolvedOptions().timeZone} company=${COMPANY_TIME_ZONE}`);
      void warnIfSchemaDrift();
      void requeueInterruptedBackfills();
      server.once("close", startSyncWorker());
      startPlantSyncScheduler();
      startRouteScheduler();
      server.once("close", stopRouteScheduler);
      startPlantEnrichmentScheduler();
      startQboProactiveRefresh();
      server.once("close", startQboCustomerSync());
      server.once("close", startInvoicePaymentSync());
      server.once("close", startContractNonRenewalSweep());
      server.once("close", startContractQuestionSweep());
      server.once("close", startCompanyDocumentExpirySweep());
      server.once("close", startEquipmentRegistrationSweep());
      server.once("close", startCampaignMembershipSweep());
    });
  })
  .catch((err) => {
    logger.error({ err }, "Failed to bootstrap server");
    process.exit(1);
  });
