# RC2 — Issued invoices keep their QuickBooks items

Governing documents: `attached_assets/Pasted--RC2-Issued-invoices-keep-the-QuickBooks-items-they-pos_1797625604354.txt`
and rule 8 of `attached_assets/revenue-categories-RULES_1797617203456.md`.

**Nothing was published. No backfill was run: the freeze action was not run against any real
company, in Development or Production. No production data was read or changed.** The only
Development database change is the additive migration below (plus disposable test companies that
the tests create and delete).

## What changed

| Area | Behaviour |
| --- | --- |
| Stored map | New nullable `invoices.qbo_item_map` (jsonb, posting key → QuickBooks item id) via `.migration-backup/migrations/0132_invoice_qbo_item_map.sql` (idempotent `ADD COLUMN IF NOT EXISTS`, DDL only). Declared in `lib/db/src/schema/invoices.ts`. `artifacts/highplains-crm/src/shared/schema.ts` has no `invoices` table (Invoice Center tables live only in the shared library schema), so there was nothing to declare there. |
| Create push | The claim's request snapshot records `itemMap` — the item used for every key the body posts (line categories, which labor-discount lines reuse, plus `fees_surcharges` when a fuel surcharge applies). Issuance copies it onto the invoice. Recovery after an unknown outcome and the DocNumber lookup path run through the same confirm step, so they copy the claim's map, not current bindings. Claims written before RC2 have no `itemMap`; those invoices stay unfrozen until the admin freeze. |
| Revision drafts | `reviseInvoice` copies the predecessor's map onto the draft explicitly. |
| Revision and drift-repair updates | Keys in the frozen map (the predecessor's map for a revision) post to their frozen item; only keys new to the invoice use current bindings. The update snapshot stores the merged map and a successful update writes it to the invoice. Nothing else in the QuickBooks body changes. |
| Readiness | `CATEGORY_NOT_LINKED` lists only keys that are not in the frozen map (an open revision uses its predecessor's map). |
| Freeze action | `POST /api/invoices/admin/freeze-qbo-items` (admin only) fills the map for issued invoices that have a QuickBooks id and no map, using current bindings by identity plus the RC1 plants → landscape materials fallback. Batches of 200 by id, each batch in a transaction holding the company's QuickBooks-items lock, and `WHERE qbo_item_map IS NULL` on every write, so it is idempotent and cannot interleave with a link change. An invoice that uses a key with no binding is left unfrozen and reported by number. Returns `{ frozen, alreadyFrozen, missingBinding, remaining }`. `GET …/status` returns `{ remaining }`. Neither route is behind the Invoice Center flag, because the rebind guard applies either way. No QuickBooks calls. |
| Freeze card | Admin-only "Freeze issued invoices" card on the QuickBooks setup page, with the remaining count, a run button, the result and the list of invoices missing a binding. English and Spanish strings. |
| Rebind guard | Link, unlink and create-and-link refuse to change a key's current effective item with 409 `{ error: "FREEZE_REQUIRED", code: "FREEZE_REQUIRED", unfrozen, message }` while any issued invoice lacks a map. The message points at the freeze card. The check runs under the company lock and before any QuickBooks call. First-time binding is always allowed, and so is a link that leaves the effective item unchanged. The setup page shows the message in the dialog or toast and refreshes the card's count. |

### Decisions to review

- **Plants uses its effective item.** While plants has no binding of its own it posts to the
  landscape materials item, so giving plants its own item counts as a change and is blocked until
  the freeze has run. Unlinking plants is allowed only when that fallback leaves the effective item
  unchanged.
- **Scope is status `issued`.** Void and superseded invoices are never updated, so they neither
  block the guard nor get frozen. An open revision draft uses its issued predecessor's map.
- **Missing bindings stay unfrozen.** The freeze does not record partial maps. The fix is to link
  the missing key (allowed, because it is a first-time link) and run the freeze again.

## Tests

New `artifacts/api-server/src/services/invoiceQboItemMap.integration.test.ts` (real PostgreSQL,
mocked QuickBooks transport), 6 tests, all passing:

1. A create records its items in the claim and on the issued invoice (plants via the fallback).
2. A recovered create, with a rebind between claim and recovery, records the claim's items.
3. After a Dec 31-style rebind, a revision posts its existing keys to the 2026 items and a new key
   to its 2027 item, and stores the merged map.
4. Frozen keys need no current link on a revision. An unlinked new key still blocks.
5. Drift repair keeps frozen items and uses current bindings only for keys missing from the map.
6. The guard blocks link, unlink, plants re-pointing and create-and-link (with no QuickBooks call)
   until the freeze has run. It allows first-time and same-item links. The freeze reports a missing
   binding, completes after that key is linked, and is idempotent. Rebinding afterwards leaves
   frozen maps unchanged.

`artifacts/api-server/src/routes/qboItems.test.ts` gained a case for the 409 `FREEZE_REQUIRED`
response.

| Command | Result |
| --- | --- |
| `vitest run` invoiceQbo.integration, invoiceRevisions.integration, invoiceQboItemMap.integration, routes/invoices, invoiceReadiness | 161 / 162 passed. The one failure is described below. |
| `vitest run` routes/qboItems, invoiceQboBody | 29 / 29 passed |
| CRM `QuickBooksSetup.contract.rendered.test.tsx` | 3 / 3 passed |
| `check-schema-drift` (with required SQL objects and declaration parity) | passed after applying 0132 to Development |
| `pnpm run typecheck` | `typecheck:libs` passed. The api-server (580) and CRM (205) leaf checks fail as before. Those counts match the last recorded baseline (ML1 report), and no diagnostic is in a file this slice added or changed. |

**Failing test, not caused by RC2:** `invoiceRevisions.integration.test.ts` › "updates the same remote
Id/number/date…" expects the PDF key `…/r1.pdf`. The code now writes `…/r1.v2.pdf`, because IC19
changed the issued-PDF naming (`ISSUED_PDF_TEMPLATE = "v2"`) without updating this assertion. The
failure is about PDF file naming, not QuickBooks items. It also fails when run alone, and RC2 does not
touch PDF code.

Full logs are in `generated-artifacts/rc2/` (ignored by git).

## Before Jan 1

An admin opens QuickBooks setup, runs **Freeze issued invoices**, links any key the card reports as
missing, and runs the freeze again until the remaining count is 0. Only then can the 2027 items be
linked. The production migration ships through the normal Publish flow, which is the owner's step.
