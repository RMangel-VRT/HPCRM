---
name: API spec codegen pitfalls
description: Inline request bodies can collide in generated exports, and a failed codegen leaves generated files deleted.
---

Define request bodies as named component schemas in the OpenAPI file, and quote
any flow-style `description` that contains a comma.

**Why:** An inline object body on a route with a path parameter produced the same
`<Operation>Body` name twice (validator and type), breaking the library build.
The generator also cleans its output folders first, so a spec error leaves every
generated file deleted and concurrently running tests fail on missing imports.

**How to apply:** Run codegen before, not alongside, test runs, and rerun it
after fixing a spec error so the generated files come back.

An operation with both a path parameter and a declared query parameter collides the
same way (`<Operation>Params` is exported as validator and type). Declare only the
path parameter and state the required query parameter in the description.
