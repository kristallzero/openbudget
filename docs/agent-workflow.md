# Agent workflow

Open the repository root in a local client session and use its workspace trust
controls. [AGENTS.md](../AGENTS.md) defines shared rules and skill routing.
[Prompt templates](agent-prompts.md) describe common requests.

| Client | Instructions | Skill discovery | Project roles |
| --- | --- | --- | --- |
| Codex | Root and workspace `AGENTS.md` | `.agents/skills/` | `.codex/agents/` |
| Claude Code | `CLAUDE.md` imports the adjacent `AGENTS.md` | `.claude/skills/` forwards to the shared source | `.claude/agents/` |
| Gemini CLI | `GEMINI.md` imports the adjacent `AGENTS.md` | `.agents/skills/` | `.gemini/agents/` |
| Cursor | Root and workspace `AGENTS.md` | `.agents/skills/` | `.cursor/agents/` |

If a client misses workspace instructions when working from the root, open the
applicable `backend/AGENTS.md` or `web/AGENTS.md` explicitly. To use an
undiscovered skill, give the client its canonical `SKILL.md` path. Use the
client's Figma integration for design tasks and keep its connection settings
local.

## Maintain the adapters

Edit `.agents/workflow.json`, `.agents/roles/`, or the canonical skills, then run:

```sh
node scripts/setup-agents.mjs --preview
node scripts/setup-agents.mjs --write
node scripts/setup-agents.mjs --check
```

Commit the source and generated changes together. The manifest records which
files the generator owns. If it detects a local edit, merge that change into the
shared source or save it in personal settings before restoring the generated
file. Reopen the client after changing its adapters. Keep account settings,
tokens, and machine-specific paths outside the project. Keep active coursework
notes in the ignored `.coursework.local/` directory.

## Delegate and select models

- `openbudget-explorer` traces the actual caller and finds relevant checks.
- `openbudget-reviewer` compares the final diff with the acceptance criteria.
- `openbudget-test-runner` runs the assigned checks on isolated local data.

The coordinator hands off the task, acceptance criteria, exact refs or diff,
permitted files and commands, and expected evidence. Give a read-only role
the full diff when it cannot use Git. Tool restrictions are applied where the
adapter supports them. In Codex, roles follow the parent session's permission
policy. See [Codex subagent settings](https://learn.chatgpt.com/docs/agent-configuration/subagents).

Start with inherited models. Compare a fast model for exploration and test
execution, a standard model for implementation and review, and stronger
reasoning for hard questions involving auth, migrations, money, or
compatibility. For visual tasks, choose a model that accepts the available
design evidence. Compare candidates in the same client on the same request
and baseline. Score correctness, scope, and evidence first, then time and
rework. Record results locally and set a per-client tier in
`.agents/workflow.json` only after a repeatable improvement.

## Check a new client session

1. Record the client version and check root and workspace instructions.
2. Confirm the six OpenBudget skills are visible. Try a feature discussion,
   a request to create an editable Figma frame, and a request to turn a Figma
   frame into code. Check that each selects its own skill.
3. Ask the client to use `openbudget-explorer` to trace the record list from
   the web caller to the repository. Confirm the assigned role returns the
   caller, API operation, and relevant checks. In Cursor, check whether its
   compatibility discovery lists the same shared skill more than once.
4. Compare results and log any unavailable capability. If subagents are
   unavailable, run the steps in the main session and record that limitation.
