# API client

`generated/schema.d.ts` is generated from the authoritative OpenAPI contract by
`npm run generate:api`. Do not edit it directly. `../client.ts` wraps
`openapi-fetch` with the generated path types and owns authentication refresh
and public API error handling.
