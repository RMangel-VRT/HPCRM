---
name: Snow handler direction
description: Approved snow planning scope, ownership and rollout boundaries.
---

The Snow handler pack is ordered SN1 → SN2 → SN3 → SN4 → SN5, with each slice starting from its predecessor's merged implementation. The shared rules are in `attached_assets/00-RULES-SN_1795987590766.md`; the approved clickable reference is `attached_assets/snow-mockup_1795987590768.html`.

**Why:** The user approved five sequential tasks for one existing CRM product, not parallel implementations or an immediate build.

**How to apply:** Read the full relevant slice and shared rules before implementing. Preserve the mockup's existing-component layout and wording without importing its sample data.

Contract Center owns coverage and contract depths; wording remains authoritative. Seasonal snow teams are separate from standing crews. Rentals/subcontractor equipment are not company assets. Plan stop order becomes a storm snapshot; run-sheet results update eligible impacts through one named mirror writer.

**Why:** The pack explicitly separates commercial facts, operational planning, storm history and company asset ownership to prevent competing sources.

**How to apply:** Preserve the complete fact-owner table and additive-only migration rules. Include company scope on new join tables too. Do not recreate the retired manual snow switch or broaden invoicing scope.

The owner explicitly approved replacing the Snow plan's one-service uniqueness
constraint to support multiple teams per property/service. This is a narrow
exception, not permission to drop columns or rewrite existing planning data.

**Why:** Multiple teams need independent assignment identities and route stops;
the original additive-only rule would otherwise prohibit the approved feature.

**How to apply:** Preserve this exception when interpreting the older shared
pack rules. All other production, migration and scope restrictions still apply.

This pack excludes mobile UI, publishing, production writes and real-customer backfills. The planning release gate is a SELECT-only counts comparison of contract coverage against the retired switch; the owner decides how to resolve gaps.

**Why:** Incomplete contract coverage could omit properties from snow service, and task approval is not authorization to repair production data or release.

**How to apply:** Report counts without customer data. Preserve Generate Tickets, Lock and Delete except the explicitly specified run-sheet completion eligibility rule.

Moving another snow crew's leader requires selecting a replacement leader in
the same save. Apply the person transfer and the old crew's replacement
atomically; never pick a leader automatically or leave a crew leaderless.

**Why:** The user resolved the conflict between move-on-save and the mandatory
crew-leader invariant by explicitly choosing a same-save replacement.

**How to apply:** Include replacement controls in team assignment flows and
validate the complete final assignment graph before changing memberships.

Numeric contract depths may generate wording only on our form while the original
default remains untouched. Manual wording edits permanently disable generation
for that draft, even if the user restores the default text. Preserve that intent
when saving/reloading a draft; blank legacy/custom wording is not an untouched
default.

**Why:** The user explicitly keeps contract wording authoritative, and equality
with previously generated text alone cannot prove that wording was untouched.

**How to apply:** Distinguish the original default, automatically generated
wording, and manually edited wording. Do not infer numeric depths from text or
mockup examples, and never regenerate wording on their form or an existing term.

Owned truck names are crew-facing identifiers chosen by the owner, not labels
that must be reconstructed from year/make/model. Do not add a nickname field or
automatically rename existing units.

**Why:** The owner identifies trucks by custom names and numbers ahead of snow
planning; manufacturer details do not identify them the way crews do.

**How to apply:** Keep the existing name primary, with the unit's own vehicle
details secondary where space allows. Preserve name-only compact chips and
leave equipment-ticket naming unchanged.
