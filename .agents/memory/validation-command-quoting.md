---
name: Validation command quoting
description: Validation configuration can reject complex inline shell commands before executing them.
---

Prefer a simple script invocation when configuring validation; do not assume a
complex inline shell command can be serialized by the validation configuration
callback.

**Why:** Multiline shell source and heavily nested quotes were rejected by the
configuration editor before execution, while a plain script invocation succeeded.
This is a configuration-serialization failure, not a failed validation run.

**How to apply:** On this error, use a simple launcher instead of repeatedly
escaping inline code. Keep temporary runners out of lasting configuration, and
restore ordinary strict validation after any explicitly authorized one-off
exception. Never replace a scoped exception with a blanket validation skip.
