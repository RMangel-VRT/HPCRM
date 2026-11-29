---
name: Isolated baseline checks
description: Capture trustworthy pre-change check results without disturbing concurrent work.
---

Run a retrospective baseline from an isolated archive of the original commit, not
by stashing the shared working directory. Keep the full logs, not just grep counts.

**Why:** A repository-wide stash briefly reverted another worker's source changes.
Untracked new files remained, so the supposed baseline included new code against
old exports. A declaration build during that window also emitted stale types.
The resulting error-count comparison was invalid despite clean stash pops.

**How to apply:** Extract only the original source/configuration needed by the
check into ignored generated output and reuse installed dependencies without
modifying the live source tree. Compare normalized failures as well as counts.
Remove the temporary source archive after checking, retaining its logs/results:
repository-wide configuration discovery may inspect ignored output directories
and mistake an archived tool configuration for a second active configuration.
Rebuild shared declarations from the actual final source before leaf checks if a
temporary source swap may have occurred. Never present mixed-source counts as a
clean baseline.

Include cross-artifact imports, not just the package being checked, and build
the archive's referenced library declarations before checking its leaf package.

**Why:** An API test can import frontend helpers. Omitting that sibling removes
its existing diagnostics and adds missing-module errors; omitting declaration
builds adds missing-output errors. Neither result is a valid baseline delta.
