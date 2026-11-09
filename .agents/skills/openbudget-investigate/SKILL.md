---
name: openbudget-investigate
description: Explain existing OpenBudget behavior or diagnose a reported defect by tracing the actual UI, API, and database path and gathering evidence.
---

# Investigate OpenBudget behavior

1. Record the action, input, expected and actual result, and relevant
   environment. Use an isolated local account or test database for any
   reproduction that writes data.
2. Locate the actual route or React caller, its request and query key, the
   matching OpenAPI operation, and the service or query involved. Read the
   closest existing check and compare current behavior with the contract.
3. Run the smallest decisive reproduction available. Distinguish a confirmed
   cause from hypotheses, and name evidence that could disprove the latter.
4. Return steps and results, file and symbol references, a concise cause or next
   experiment, and an optional fix proposal. Leave source edits to a separate
   implementation request.
