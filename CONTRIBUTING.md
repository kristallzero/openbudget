# Contributing

Thank you for contributing to OpenBudget.

1. Keep each change focused and document user-visible behavior.
2. Update `api/openapi.yaml` first for API changes and regenerate its JSON copy.
3. Run the relevant formatter and tests before proposing a change.
4. Keep documentation and code comments in English.
5. Do not add features outside the active milestone without agreement.

Before proposing a change, run backend tests, web lint/tests/build, and
`npm --prefix web run check:api`. Set `TEST_DATABASE_URL` to include PostgreSQL
repository integration tests.

By contributing, you agree that your work may be distributed under AGPL-3.0-or-later.
