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
