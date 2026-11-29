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
