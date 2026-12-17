---
name: Signed-in screenshots without seeding
description: How to capture screenshots of admin/office-only CRM pages when no usable dev sign-in or data exists.
---

The development database's known sign-in (Randy) is a crew supervisor, and dev has little project/estimate data, so admin/office pages cannot be shown live without seeding or changing roles — both of which need user approval.

Capture them instead from the real running CRM dev server with puppeteer-core (in the pnpm store) and Nix Chromium, intercepting `/api/*`: answer `/api/auth/me` with an admin user, answer the page's endpoints with a fixture, refuse writes, and answer everything else empty. State this method in the report.

**Why:** The Screenshot tool cannot sign in, and the testing subagent would still face missing roles/data; this keeps the real app shell, CSS and components while touching no data.

**How to apply:** Keep the harness script in ignored `generated-artifacts/`, store the images under the report's tracked `assets/` folder.
