# OpenBudget contributor guide

OpenBudget is a self-hosted budgeting monorepo. The Go API in `backend/`
uses PostgreSQL. The React app in `web/` uses the contract in `api/`.
Accounts, categories, records, and basic analytics already exist. Record
editing, filters, and cursor pagination are available in the API. Trace the
actual web flow before deciding what still needs to be built.

## Scope and workflow

- Use the current request, accepted decisions, and checked-in documentation to
  define scope. Keep personal planning notes and local backlogs private.
- Keep shared repository and design artifacts focused on the product. Do not
  include personal background or private task context in shared materials.
- Read [backend rules](backend/AGENTS.md) or [web rules](web/AGENTS.md) before
  touching those workspaces. Check Git status and preserve existing work.
- Trace the affected behavior, identify dependencies and observable acceptance
  criteria, make a focused change, run relevant checks, and review the final
  result against the request. Report actual commands, results, and gaps. Update
  the local backlog when present and the verified task affects it.
- Keep the monorepo and treat `api/openapi.yaml` as the contract source. After
  changing it, run `./scripts/generate-openapi.sh` and
  `npm --prefix web run generate:api`. Keep API and repository documentation
  in English. English is the primary language for the product, design, and
  source copy; provide Russian localization and Russian design variants too.
  Follow the existing handler → service → repository direction
  and use native `pgx/v5` and `pgxpool`.
- Keep work within the active task and agreed implementation stage. Settle
  platform and stack choices before adding future clients. Do not add CI/CD
  without an explicit request.
  Keep credentials in the client or environment, separate from tracked files
  and local notes. Use an isolated local database for mutation and smoke checks.

## Choose a skill by the requested result

| Request | Skill |
| --- | --- |
| Explore a feature idea and agree on a brief | `openbudget-brainshtorm` |
| Implement an agreed change | `openbudget-change` |
| Explain existing behavior or diagnose a defect | `openbudget-investigate` |
| Review a diff or acceptance evidence | `openbudget-review` |
| Create or revise editable screens in Figma | `openbudget-figma-design` |
| Turn a Figma frame into OpenBudget UI code | `openbudget-figma-implementation` |

Skills live in `.agents/skills/`. Read the relevant `SKILL.md` directly if
the client does not discover it. See the [agent workflow](docs/agent-workflow.md)
for client setup, roles, and verification.

Delegate independent exploration, test execution, or review when useful and
permitted by the session. Use at most two children or the client's lower limit.
Assign one owner to each changed file, generated contract, and test database.
The coordinator integrates results. Pass the question, acceptance criteria,
exact refs or diff, permitted paths and actions, and expected evidence. If
delegation is unavailable, perform the work in the main session and report it
as such.
