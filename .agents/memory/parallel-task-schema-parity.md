---
name: Parallel task schema parity
description: Extra development database objects can belong to another unmerged task fork.
---

Do not drop unrelated Development database objects to make a task fork's
declaration-parity check pass during parallel work.

**Why:** Task forks isolate source changes, but concurrent work can add schema
objects to the shared Development database before those declarations reach this
checkout. A strict catalog comparison then reports extra objects even when the
current task's own migration and declarations match.

**How to apply:** Identify whether every reported difference belongs to parallel
work, retain the check output, and let the owning work merge before rechecking.
Do not copy another task's incomplete declarations or suppress the parity check.
An unrelated parity failure is still a failed validation, not a passing result.

The owner may explicitly authorize a bounded exception for another unmerged
task's known schema objects. That permission is not a blanket Snow or schema
exemption: retain every ordinary prerequisite and compare the complete approved
object definitions, rejecting additional or changed differences.

**Why:** Shared Development can contain another task's schema before its code
merges; the owner can permit an independent task to finish without importing or
deleting that work.

**How to apply:** Record the exact approved scope and evidence, keep the default
checker strict, and restore ordinary validation after the authorized one-off run.

Keep the ordinary validation command in the committed final configuration.
Do not point it at an ignored local script and rely on cleanup during or after
completion to restore it.

**Why:** Completion review can capture the temporary workflow registration
before cleanup; the resulting clean checkout cannot execute an ignored script.
Attempts to coordinate restoration while completion runs did not make that
registration safe to ship.

**How to apply:** Restore the normal command before the final completion
attempt. If strict parity is still blocked by another branch's unmerged objects
and no clean final-state exception mechanism is available, report the blocker
and let the owning work merge rather than repeatedly registering local gates.

**Owner-authorized exception (2026-11-30):** the declaration-parity check temporarily skips only the undeclared SN4 tables snow_plan_needs, snow_site_settings and snow_team_stops. It fails on its own if any of them gains a declaration. Remove the exception when SN4 merges; no other drift is allowed.
