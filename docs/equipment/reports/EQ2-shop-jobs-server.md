# EQ2: Shop jobs, server side

Shop jobs, their items, parts and history, and the `/api/shop` job endpoints.
No pages were added. Nothing was published or written to Production.

## Changed files

- `.migration-backup/migrations/0136_shop_jobs.sql`: additive, safe to re-run, no data statements. Applied to Development.
- `lib/db/src/schema/schema.ts`, `artifacts/highplains-crm/src/shared/schema.ts`: four tables, two file columns, the three `job_id` foreign keys.
- `lib/db/src/equipmentService.ts`: look-over list, unit status rule, days down, job total, `equipmentDescription()` (the CRM now re-exports it).
- `artifacts/api-server/src/services/shopJobs.ts` (new), `routes/shop.ts`, `services/equipmentShop.ts`, `services/equipmentReadings.ts`.
- `routes/routes.ts`: deleting a unit with shop history now answers 409 with a reason.
- `docs/ownership/data-ownership-map.md`.
- Tests: `routes/shopJobs.integration.test.ts` (new), `lib/equipmentService.test.ts`.

## What the audit found

- The legacy equipment file route builds its schema from the table, so the new
  `job_id` and `document_kind` columns would have become writable through it.
  Both are omitted from `insertEquipmentFileSchema`.

## Choices where the slice was silent

- Moving a job to **waiting on parts** counts as working on it: an active unit
  becomes in repair and a repair gets `down_from`. `started_on` is set only by
  "in the shop".
- Moving a job back to **up next** does not change the unit's status.
- A service needs at least one task. When nothing is due and none is sent, the
  answer is 422 `NO_SERVICE_TASKS`.
- A new part defaults to quantity 1 and "here", as in the mockup.
- A canceled job's total is 0, and it can no longer be edited.
- Retired units take no new jobs. An already open job can still be closed.
- Finishing from "up next" is allowed.

## Verification

- New and existing shop, equipment and Snow API tests: 85 pass, 1 skipped.
  CRM equipment presentation and Snow library tests: 47 pass.
- Typecheck matches the baseline: libraries clean, API 592 and CRM 207 existing errors.
- Schema drift, required SQL objects and declaration parity pass on Development.
- The API production bundle builds.

## Left open

- Attaching a photo or invoice to a job is EQ3 step 3 (existing equipment file
  flow). It must accept `jobId` and `documentKind` again and check that the job
  belongs to that unit and company. `GET /jobs/:id` already returns the files.
- Item labels and service titles are stored in English.
- No page calls these endpoints yet, so the client-side
  `invalidateEquipmentProjections` call belongs to the pages slice.
- The API takes longer than the workflow's 300 s limit to start in this
  Development database (also recorded by EQ1).
