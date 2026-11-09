---
name: openbudget-change
description: Implement an agreed OpenBudget change across the Go API, PostgreSQL, React web app, or generated contract. Use for changes to code and verification.
---

# Implement an OpenBudget change

Read the root and applicable workspace instructions. Trace the actual caller
and define observable acceptance before editing. Reuse existing code and tests
where they cover the changed behavior.

Read only references that match the change:

- [API and backend](references/backend.md) for contracts, SQL, authorization,
  validation, money, or migrations.
- [Web](references/web.md) for React routes, forms, typed requests, queries,
  and UI states.
- [Client compatibility](references/compatibility.md) for changes to request or
  response semantics, auth, date and money formats, or pagination.

If the API contract changes, regenerate its JSON and web types in the same
change. Verify from the nearest layer that can observe the behavior, then run
the relevant workspace checks and the repository's pre-submission checks.
Review the final diff against acceptance. Report commands, results, skipped
checks, and any remaining client follow-up.
