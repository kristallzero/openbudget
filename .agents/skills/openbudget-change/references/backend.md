# API and backend

- Start with the route in `backend/internal/handlers/routes.go` and follow
  the handler, service, and repository for the actual operation. Check the
  corresponding OpenAPI operation, request models, and public error mapping.
- Verify account ownership on both the selected resource and related IDs, such
  as a record's category. Check transaction boundaries for changes spanning
  several rows. Keep monetary calculations in integer minor units.
- For a public contract change, edit `api/openapi.yaml`, then run
  `./scripts/generate-openapi.sh` and `npm --prefix web run generate:api`.
  Review both generated outputs and run `npm --prefix web run check:api`.
- Check the affected Go packages, then run `go test ./...` from `backend/`.
  For query or migration behavior, use the repository integration tests with
  `TEST_DATABASE_URL` set to an isolated PostgreSQL database. Check migrations
  against representative existing data when a change affects it. Exercise
  auth or API boundaries through the existing `scripts/e2e-api.mjs` when useful.
