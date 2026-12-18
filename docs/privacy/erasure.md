# Erasure request workflow

The API puts a deliberate confirmation boundary in front of irreversible
erasure. Eligibility and execution remain application use cases: the HTTP
layer authenticates and authorizes the caller, validates request shape, and
translates use-case results without deciding legal eligibility or accessing
repositories.

## API

The routes are mounted at `/v1/compliance/erasure` when the composition
container supplies the compliance erasure workflow.

### Submit an erasure request

```http
POST /v1/compliance/erasure
X-User-Id: usr_42
```

The caller identity comes from the authenticated request context. The API
returns the eligibility decision with the request so a denied or deferred
request is not mistaken for an immediately executable one:

```json
{
  "requestId": "erase_8f12",
  "status": "pending",
  "eligibility": {
    "decision": "deferred",
    "reason": "A mandatory retention period is still active.",
    "deferredUntil": "2027-01-15T00:00:00.000Z"
  }
}
```

### Read eligibility

```http
GET /v1/compliance/erasure/erase_8f12
X-User-Id: usr_42
```

Only the subject who submitted the request can read it. A request owned by
another subject is returned as not found, avoiding an existence oracle.

### Confirm and execute

```http
POST /v1/compliance/erasure/erase_8f12/confirm
Content-Type: application/json
X-User-Id: usr_42

{
  "email": "ada@example.com",
  "password": "<current password>",
  "confirmed": true
}
```

The API checks ownership and the latest request state first. A denied or
deferred request returns `409 Conflict` with its decision and reason. For an
eligible request, it verifies the password using the normal credential
authentication use case, verifies that authentication resolved to the caller,
then immediately invokes the erasure use case. An explicit `confirmed: true`
is required by the input schema.

This uses password re-authentication rather than a separate confirmation
token: a short-lived token would prove that the caller completed an earlier
step, not that they still control the account immediately before an
irreversible action. Password-only accounts are supported by the current
authentication use case; if MFA is required, an incomplete MFA challenge is
not accepted as re-authentication.

### Governance override

```http
POST /v1/compliance/erasure/erase_8f12/override
Content-Type: application/json
X-User-Id: staff_7

{
  "reason": "The exemption was reviewed and is no longer applicable."
}
```

This endpoint checks the caller's global RBAC grant for
`compliance:erasure:override`; a client-supplied permissions header is not
accepted. The override use case receives the staff actor and reason, and a
successful override is recorded as `erasure.override` in the audit chain.
Only the request id is included in audit metadata, not the reason or erased
subject data.

## Composition boundary

The API consumes `ErasureWorkflowUseCases` from `@verixa/compliance`.
`ContainerOverrides.erasure` supplies the application implementations when
they are available. The routes are not registered when this dependency is
absent; returning a success-shaped response or pretending to execute erasure
would be unsafe. This seam allows the route work to proceed independently
from eligibility and hard-erasure implementation, without introducing
business logic or persistence into the HTTP layer.
