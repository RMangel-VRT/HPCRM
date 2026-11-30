---
name: Shared PDF paginator contract
description: Why multi-table documents need rendered-text checks, not just HTML assertions.
---

The shared kit's single-pricing-table paginator is a semantic opt-in, not a
styling attribute. Do not apply it casually to a document with multiple tables.
Preserve table order through native print flow unless the whole pagination
protocol is deliberately extended.

**Why:** While building statements, HTML assertions passed but rendered PDF
checks found the invoice rows had disappeared and the payment section moved
ahead of the branch breakdown. The pricing paginator copies only its annotated
rows and relocates its totals group.

**How to apply:** A new document template needs rendered-text coverage for every
required row and section, plus a multi-page footer/clearance check. An HTML-only
golden cannot detect these renderer transformations. This is a template
integration constraint, not authorization to change existing invoice pagination.
