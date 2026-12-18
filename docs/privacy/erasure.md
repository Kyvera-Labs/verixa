# Erasure request API

The API is an adapter for the compliance use cases. It never decides whether a request is eligible
or directly deletes data. The eligibility policy and erasure use case own those decisions so legal
holds, retention rules, and the final irreversible operation cannot be bypassed by another
transport.

The routes are mounted under `/compliance/erasure`. The use cases are supplied through the API
composition root; until the compliance package is wired in, the routes return `NOT_IMPLEMENTED`
rather than claiming a request was accepted.

## Submit a request

The caller's authenticated user ID is taken from the request context, not from a caller-selected
subject in the body.

```http
POST /compliance/erasure/requests
X-User-Id: usr_123
Content-Type: application/json

{}
```

The API responds `202 Accepted` with the created request's status:

```json
{
  "requestId": "ers_456",
  "status": "pending",
  "requestedAt": "2026-12-18T16:00:00.000Z"
}
```

## Check eligibility

```http
GET /compliance/erasure/requests/ers_456
X-User-Id: usr_123
```

The response includes the policy reason and, when deferred, the date the request may be reconsidered:

```json
{
  "requestId": "ers_456",
  "status": "deferred",
  "reason": "An active legal hold prevents immediate erasure.",
  "deferredUntil": "2027-01-01T00:00:00.000Z"
}
```

Denied and deferred responses retain their policy reason so the requester is not left with an
ambiguous status.

## Confirm and execute

The final request requires both an explicit `confirm: true` and a fresh password authentication in
the same HTTP call:

```http
POST /compliance/erasure/requests/ers_456/confirm
Content-Type: application/json

{
  "email": "user@example.com",
  "password": "<current-password>",
  "confirm": true
}
```

The route calls the erasure use case only after password re-authentication succeeds. A user ID from
the request body or a stale identity header is not used to select the account for deletion. The
use case remains responsible for confirming ownership and current eligibility immediately before
execution.

The request intentionally does not split re-authentication and confirmation into separate calls:
that would widen the interval between proof of identity and the irreversible action. A one-click
confirmation was rejected because it cannot prove the user is still in control of their account.

## Administrative override

Governance staff can approve or deny an exception using the elevated
`compliance:erasure:override` permission:

```http
POST /compliance/erasure/requests/ers_456/override
X-User-Id: usr_governance
X-Organization-Id: org_1
Content-Type: application/json

{
  "decision": "approve",
  "reason": "Governance exemption review completed."
}
```

Successful overrides are recorded as `compliance.erasure.override` audit events, including the
decision, organization, and administrator-supplied reason. Permission failures do not call the
override use case or create an audit event.
