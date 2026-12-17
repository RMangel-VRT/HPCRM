---
name: Stage colour rule
description: Project Center colour convention — how job steps, ticket types and money map to colour tokens.
---
A job step's colour is the colour of the ticket a job is at that step (Randy, Dec 16 2026). Requests magenta, Estimates copper, Work blue, Needs Billing green, Closed grey; RFP purple, Task teal, To-Do grey.

**Why:** colour should delineate a job's steps everywhere in the app; money is green, never amber, except drafts/waiting/warnings.

**How to apply:** use the `--stage-*` / `--tt-*` / `--money-draft` tokens, never hex in components; where a status is known, pick hue via the status-aware helper so a New Estimate Request shows Requests magenta. Customer PDFs and the `--ts-*` dot scale keep their own palettes.
