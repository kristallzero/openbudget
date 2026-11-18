# Web changes

- Start at `web/src/routes/router.tsx` and follow the real page or feature.
  `BudgetDashboard` coordinates record, category, and analytics queries.
  Requests, auth refresh, and normalized errors live in `web/src/api/client.ts`.
- Keep user input on submission errors and account for loading, empty,
  validation, and retry states. Use React Aria behavior with the owned Material 3 Expressive components and
  existing form schemas; the old MUI presentation is being replaced.
- Include filters and record type in query identity when they affect results.
  Reset cursor state on filter changes. Check invalidation of records and
  related analytics after mutations.
- Use existing nearby Vitest cases and verify the affected flow in the browser
  when its behavior depends on layout, keyboard interaction, or network state.
