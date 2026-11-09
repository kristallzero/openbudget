# OpenBudget prompt templates

Use a normal task request and replace the bracketed fields.

## Implementation

> Implement [agreed change] for [user flow]. The result must satisfy
> [observable acceptance cases] within [scope and constraints]. Trace the
> existing caller and contract, then return the focused diff, verification
> commands and results, and any unchecked acceptance cases.

## Review

> Review [head and working-tree diff] against [comparison base] and
> [acceptance criteria]. Return actionable findings by severity with file and
> line, trigger, and evidence. State the reviewed scope and any gaps.

## Debugging

> Investigate [actual result] when [steps and input] in [environment].
> Expected behavior is [result]. Return the smallest reproduction, the
> affected execution path, and the supported cause or next decisive check.

## Documentation

> Write or update [document] for [audience] about [topic]. Use [code,
> contract, or observed behavior] as the source. Include [required examples
> or steps]. Return the updated text and indicate which commands and facts
> were verified.
