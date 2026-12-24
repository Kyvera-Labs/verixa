# Consent

Consent is recorded as an append-only history and enforced where a consent-dependent action would
otherwise happen. Recording alone is a paper trail; the guard below is what makes it operational.

> Scope note: this document covers the use cases, the audit integration and the enforcement guard
> (roadmap issues 473 to 475). The consent domain model is only partly in place: a
> minimal `ConsentRecord` and an in-memory repository exist so those pieces could be built and
> tested. A durable repository and the full purpose catalogue still have to land, and until they do
> consent state does not survive a restart.

## The model in one paragraph

A `ConsentRecord` says: this subject, for this purpose, is now `granted` or `withdrawn`, as of this
time, against this version of the consent text. Records are never edited. A change of mind is a new
record, so the current state of a purpose is simply its latest record, and everything before it
remains as evidence of what the subject agreed to at the time.

A grant must name the policy version the subject saw. Without it, a later policy rewrite would
silently change what an old consent covered. A withdrawal needs no version and is never refused for
lacking one.

## Recording and withdrawing

`RecordConsent` and `WithdrawConsent` are the single entry points for changing consent. Each one
validates the input, appends a record, publishes a `compliance.consent.granted` or
`compliance.consent.withdrawn` event, and then runs the dependent-feature check.

**Withdrawal is idempotent by design.** Withdrawing when nothing was granted, or when consent is
already withdrawn, succeeds and appends a new `withdrawn` record. Two alternatives were rejected:

- _Return an "already withdrawn" error._ A person exercising a right should not be handed a
  confusing failure, and clients would have to special-case it.
- _Skip the write when already withdrawn._ This needs a read before the write, which races with a
  concurrent grant and could leave consent active after the subject asked to remove it. It also
  throws away the fact that the request was made.

The price is an extra history row on a repeated call. That is accurate: the request happened.

**Side effects cannot undo the change.** Once the record is appended it is authoritative. If an
event subscriber or the dependent-feature check fails, the failure goes to the `onError` callback
and the call still succeeds, because reporting an error would invite a retry of something that
already worked.

**Dependent features.** A `ConsentDependentFeatureCheck` port reports which active features rely on
a purpose, and the outcome returns them so the caller can act (for example by cancelling a scheduled
marketing send). With nothing registered the list is empty.

## Audit integration and history

`ConsentAuditSubscriber` listens for both events and writes one hash-chained audit entry per change
(`consent.granted` or `consent.withdrawn`). Every grant and withdrawal is audited, including
repeated withdrawals. The entry carries the purpose, record id, policy version and source, plus the
subject and the actor. It carries no personal data, so the audit log can follow a different
retention schedule from the data it describes.

The subscriber depends on a structural `execute` port rather than on `@verixa/audit`, the same seam
the rate-limiting package uses, so `@verixa/compliance` does not take on audit persistence.

`QueryConsentHistory` returns a subject's timeline grouped by purpose, purposes sorted by name and
entries oldest first, with the current status of each purpose. It sorts by timestamp itself instead
of trusting the repository, because the timeline is evidence and a storage-order result would
silently reorder it. Entries sharing a timestamp keep the order they were appended in.

## Enforcement

`ConsentGuard` answers one question: is consent for this purpose in force for this subject right
now? It reads the latest record on every call.

**There is no cache, so the staleness window is zero.** A withdrawn subject is blocked on the very
next attempt. A cache would save one indexed lookup per gated call and cost a window in which a
withdrawn subject is still processed, which is the failure the guard exists to prevent. If
measurements ever justify one, it needs a documented TTL and invalidation on withdrawal.

**It fails closed.** Absent consent denies, and a repository error propagates instead of allowing.

### Where it is applied

- **HTTP routes.** `app.requireConsent(purpose)` returns a `preHandler`. Attach it to the routes that
  need consent; routes without it are untouched. It answers `403 CONSENT_REQUIRED` with the purpose
  in `details`, and `401` when the request has no authenticated subject.

  ```http
  GET /v1/example
  -> 403
  {"error":{"code":"CONSENT_REQUIRED","message":"Consent for \"marketing_notifications\" has not been given.","details":{"purpose":"marketing_notifications"},"requestId":"..."}}
  ```

- **Notifications.** `ConsentGatedNotificationSender` decorates the configured
  `NotificationSender`. Messages with `category: "marketing"` are delivered only if the
  `marketing_notifications` purpose is granted for `subjectId`; otherwise the send returns
  `NOTIFICATION_CONSENT_REQUIRED` and nothing is delivered. A marketing message with no `subjectId`
  is refused, because an unattributed message cannot be shown to have consent.

  Other categories pass through. Security, account, billing and product messages are needed to run
  the account, and gating them would let a withdrawal silence a password-reset email.
