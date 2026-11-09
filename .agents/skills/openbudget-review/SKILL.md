---
name: openbudget-review
description: Review an OpenBudget diff against its requirements and find concrete defects, missed acceptance cases, and compatibility risks.
---

# Review an OpenBudget change

Obtain the intended comparison base, final head and working-tree changes in
scope, and acceptance criteria. If Git is unavailable, ask the coordinator for
the full diff and exact refs. Review the integrated change independently of the
implementer's summary.

Trace affected user flows. Prioritize account isolation, data integrity,
money and date semantics, contract drift, stale query results, and regressions
in existing clients where relevant. Consult the affected [backend](../openbudget-change/references/backend.md),
[web](../openbudget-change/references/web.md), or [compatibility](../openbudget-change/references/compatibility.md)
reference. Inspect existing checks and identify a concrete gap before proposing
new coverage.

Return actionable findings by severity with file and line, trigger, consequence,
and reproduction or evidence. State what was checked and any missing evidence.
If the reviewed scope has no findings, say so and identify any material
verification gap. Leave the diff untouched.
