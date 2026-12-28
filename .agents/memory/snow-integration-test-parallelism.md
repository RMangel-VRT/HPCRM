---
name: Snow integration tests in parallel
description: Why the snow API suite can fail with a deadlock or a timeout that a single file does not
---

Run the whole snow API suite with `--no-file-parallelism` and a longer test timeout.

**Why:** some files apply migration SQL to the shared development database in setup, which can deadlock with files querying the same tables; slow cases also pass the 5 second default.

**How to apply:** before treating a snow suite failure as a regression, re-run it serially.
