# Web guide

- Use TypeScript, React, React Aria Components, React Router, TanStack Query,
  React Hook Form, and Zod patterns. Routes live in `src/routes/`, route pages
  in `src/pages/`, feature UI in `src/features/`, reusable UI in
  `src/components/`, shared layout in `src/layouts/`, and theme configuration
  in `src/theme/`. Build the owned Material 3 Expressive UI kit with shared
  tokens and English/Russian copy. Default to System with Light/Dark overrides.
  Creation buttons have centered text without a plus icon in every state.
  Field outlines are 56 px; helper/error text wraps below in normal flow.
- Put requests in `src/api/client.ts`. Reuse its typed `openapi-fetch` client,
  refresh behavior, and public error handling. Regenerate
  `src/api/generated/schema.d.ts` from `api/openapi.yaml` with
  `npm --prefix web run generate:api` from the root.
- Check the actual route, query keys, and mutation invalidation for affected
  screens. Verify user-visible loading, empty, success, and error states.
- Run relevant Vitest cases first. From `web/`, use `npm run lint`,
  `npm test`, and `npm run build` for the web suite. Use `npm run check:api`
  to verify generated API types.
