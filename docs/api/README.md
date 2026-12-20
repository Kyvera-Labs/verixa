# Verixa API Tooling

## Postman Collection

Verixa generates a Postman Collection v2.1.0 artifact and environment templates directly from [`apps/api/openapi/openapi.yaml`](../../apps/api/openapi/openapi.yaml):

- `verixa.postman_collection.json` — collection grouped by OpenAPI tag, configured with collection-level bearer auth (`{{bearerToken}}`) and `{{baseUrl}}`.
- `verixa.local.postman_environment.json` — local development environment (`http://localhost:3000`).
- `verixa.staging.postman_environment.json` — staging template (`https://api.example.com`).

### Usage

1. Import `verixa.postman_collection.json` (or download the `postman-collection` artifact from CI) into Postman.
2. Import `verixa.local.postman_environment.json` and select it as the active environment.
3. Set `bearerToken` in the environment to a valid session access token before invoking authenticated endpoints.

### Regenerating Locally

```bash
pnpm postman:generate
```

### Design Rationale

- **Derived from OpenAPI rather than hand-maintained:** Hand-maintaining a Postman collection alongside `openapi.yaml` causes endpoint, parameter, and auth drift. Generating the collection from the OpenAPI contract keeps a single source of truth and lets CI regenerate the downloadable artifact automatically whenever `openapi.yaml` changes.

## Verixa OpenAPI 3.1 Specification

This directory contains the generated OpenAPI 3.1.0 specification for the Verixa HTTP API (`docs/api/openapi.json`).

### Why generated from Fastify + Zod instead of hand-written YAML

Hand-written OpenAPI specifications drift from route implementations as soon as a field is added, renamed, or tightened in validation. By deriving the OpenAPI 3.1 document directly from the same Zod schemas registered with Fastify (`registerZodSchema` in `apps/api/src/openapi/zod-registry.ts`) and the live route table (`registerOpenApi` in `apps/api/src/plugins/openapi.ts`), runtime validation and API documentation share a single source of truth.

We rejected maintaining a separate hand-written spec as the primary contract because it requires duplicate edits on every endpoint change and silently diverges when a route's Zod schema changes.

### Endpoints

- **`GET /openapi.json`**: Serves the live OpenAPI 3.1.0 JSON document generated from all registered Fastify routes and Zod schemas.
- **`GET /docs`**: Interactive Swagger UI (enabled in non-production environments).

### Regenerating `docs/api/openapi.json`

Whenever you add, remove, or modify an API route or its Zod request/response schemas, regenerate `docs/api/openapi.json` from the repository root:

```bash
pnpm --filter @verixa/api exec tsx -e "
  import { writeFileSync } from 'node:fs';
  import { buildApp } from './src/app.js';
  const container = { identity: {}, authorization: {}, audit: {}, governance: {}, governancePolicies: {} };
  const app = buildApp({ container });
  await app.ready();
  const res = await app.inject({ method: 'GET', url: '/openapi.json' });
  writeFileSync('../../docs/api/openapi.json', JSON.stringify(res.json(), null, 2) + '\n', 'utf8');
  await app.close();
"
```

### CI Drift Check

`.github/workflows/openapi-check.yml` runs `apps/api/src/plugins/openapi.spec.ts` on every pull request and push to `main`. The test boots `buildApp`, fetches `/openapi.json`, validates the OpenAPI 3.1 structure and `$ref` integrity, and fails if the generated document differs from `docs/api/openapi.json`.
