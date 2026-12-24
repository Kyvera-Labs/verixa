# Tutorial: Building GDPR Compliance (Issues 461–480)

This walkthrough follows one question through `packages/compliance`: **what
does it take for a system to answer "show me everything you hold about me" and
"delete me" correctly, and to keep a promise about how long it holds the rest?**
It covers data classification, cross-context subject resolution, export,
erasure, retention and consent, as one system rather than six features, and
links each claim to the code and the test that makes it true.

It is written for engineers who know the domain model of a service like this
one but have not built privacy tooling before. It assumes no legal background;
where law decides a design, the page says which rule and why. It is not legal
advice.

## Read this first: what exists and what does not

The phase is not finished, and a tutorial that pretended otherwise would teach
the wrong thing. Each section below says which of its parts are on `main`.

| Concept                   | Roadmap issue | State on `main`                                                                                                                    |
| ------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Classification registry   | 461           | Implemented                                                                                                                        |
| Subject resolution        | 462           | Implemented                                                                                                                        |
| Export use case           | 463           | Implemented                                                                                                                        |
| Export request API        | 464           | Not yet                                                                                                                            |
| Erasure eligibility seam  | 465           | A port only ([`erasure-workflow.ts`](../../../packages/compliance/application/erasure-workflow.ts)); no eligibility implementation |
| Hard erasure, tombstone   | 466, 468      | Not yet; the workflow port exists                                                                                                  |
| Erasure request API       | 467           | Implemented against the port                                                                                                       |
| Retention model and job   | 469, 470      | Implemented                                                                                                                        |
| Legal holds               | 471           | Consulted through a port; no implementation                                                                                        |
| Consent                   | 472–475       | Not on `main`                                                                                                                      |
| Privacy review gate       | 476           | Not on `main`                                                                                                                      |
| DPIA template and example | 477           | [Template](../../privacy/dpia-template.md), [example](../../privacy/dpia-identity-verification.md)                                 |
| Admin dashboard API       | 478           | Implemented against read-only ports ([guide](../../privacy/admin-dashboard.md))                                                    |
| Coverage gate, public API | 479, 480      | Implemented                                                                                                                        |

That table is itself a design point, covered in
[section 8](#_8-ports-first-why-the-unfinished-parts-still-compose): the system
is built so the missing pieces are _named seams_, not gaps.

## 1. Classification: you cannot protect what you have not named

Every later workflow asks one question: **is this field personal data, and how
sensitive is it?** If each workflow answers it for itself, they will answer
differently, and the disagreement will be found by a regulator.

So the answer lives in one place: a registry mapping every Prisma column to a
[`DataClassification`](../../../packages/compliance/domain/data-classification.ts)
(`public`, `internal`, `sensitive`, `restricted`) and a separate `personalData`
flag ([registry](../../../packages/compliance/infrastructure/classification-registry.ts),
[guide](../../privacy/data-classification.md)).

Two decisions are worth understanding.

**Sensitivity and "is personal data" are different questions.** A password hash
is `restricted` (leaking it is catastrophic) and is _not_ personal data for a
subject-access request (you do not hand someone their own hash in an export).
Merging the two would either leak security material into exports or force every
caller to keep an exception list. The guide records this as a rejected
alternative.

**The registry must fail the build, not the audit.** It is checked against the
generated Prisma client, so adding a column without classifying it stops
startup, and the tests cover both directions:
[`classifies every scalar column in the Prisma schema`](../../../packages/compliance/infrastructure/classification-registry.spec.ts)
and `fails when a new Prisma column has no classification` in the same file. A
registry kept by convention is correct on the day it is written and wrong a
quarter later.

## 2. Subject resolution: find everything about one person, once

Export needs "all of a person's data". Erasure needs the same list. Writing the
traversal twice means the two will drift, and drift here means exporting less
than you delete or deleting less than you exported.

[`DataSubjectResolver`](../../../packages/compliance/application/data-subject-resolver.ts)
is that single traversal. The tension it resolves is **bounded-context
isolation against a cross-cutting rule**: identity, credentials, verification
and the others deliberately cannot see one another's internals, yet "all of this
person's data" crosses all of them. The answer is that the resolver does not
reach into any context. Each context registers a classified model and a source
for it, and the resolver walks the registry
([data subject resolution](../../privacy/data-subject-resolution.md)).

What the tests pin down, in
[`data-subject-resolver.spec.ts`](../../../packages/compliance/application/data-subject-resolver.spec.ts):

- `picks up a new context as soon as its classified model is registered`: new
  contexts need no change to the resolver.
- `fails closed with the context and model when a source cannot be read`: a
  partial manifest is never returned, because a partial manifest passed to
  erasure is a half-finished deletion that looks complete.
- `returns a recursively frozen read-only snapshot`: resolving cannot change
  anything, so it is safe to run for export without side effects.

The real-database version is
[`tests/integration/data-subject-resolution.spec.ts`](../../../tests/integration/data-subject-resolution.spec.ts).

## 3. Export: access and portability from one code path

[`ExportUserData`](../../../packages/compliance/application/use-cases/export-user-data.ts)
turns a manifest into a versioned JSON document
([`user-data-export.ts`](../../../packages/compliance/domain/user-data-export.ts),
[guide](../../privacy/data-export.md)). Article 15 (access) and Article 20
(portability) are different rights over the same data, which is why one builder
serves both. Structured JSON, rather than a PDF or an HTML page, is chosen
because portability is only real if another system can read it.

The use case does not decide what is personal data; it asks the registry.
Its tests in
[`export-user-data.spec.ts`](../../../packages/compliance/application/use-cases/export-user-data.spec.ts)
include `rejects a resolver manifest for a different data subject`, a guard
against the most damaging bug in this area: handing one person another's data.
The export carries a schema name and version
([`USER_DATA_EXPORT_SCHEMA_VERSION`](../../../packages/compliance/domain/user-data-export.ts))
so consumers can tell when the format changes.

Not yet built: the request API and asynchronous delivery. The
reason it exists is practical: a large export is a slow job, and a sensitive
payload should leave through a short-lived, re-authenticated link, not as a
synchronous response.

## 4. Erasure: where Issue 054 comes back

[Issue 054](../../../planning/issues/phase-03-database-persistence.md) gave
`User` a soft delete: `delete()` sets the status and stamps `deletedAt`
([`user.ts`](../../../packages/identity/domain/entities/user.ts)), and default
queries stop returning the row. That honours "delete my account" while keeping
foreign keys and the audit trail intact.

It was also written with an explicit warning, in
[the database guide](../../guides/database.md#soft-delete-is-not-erasure):
**soft delete retains personal data.** The email, the name and every audit
record are still there and still readable. "We set a flag" is not erasure under
the GDPR, so Phase 24 exists partly to finish what 054 started, by anonymising
the personal fields while keeping the row and its id. That keeps referential
integrity and the shape of the audit trail, and removes the identity.

Erasure also cannot be a bare delete, because the law pulls two ways: Article 17
gives the right to erasure, and other obligations (tax records, an active legal
hold, a fraud investigation) require some data be kept. So the workflow has a
decision step before the irreversible one.

On `main` this is the [erasure request API](../../privacy/erasure.md) over the
[`ErasureWorkflowUseCases`](../../../packages/compliance/application/erasure-workflow.ts)
port. A request is created with an eligibility of `eligible`, `deferred` or
`denied`, and the response says which, so a person told "not yet, a retention
period applies" is not left to find out by trying again. The route tests, in
[`erasure.spec.ts`](../../../apps/api/src/routes/compliance/erasure.spec.ts),
show the safety properties:

- `submits a request, exposes eligibility, then re-authenticates immediately
before erasure`: confirmation needs the password again, not an earlier token,
  because a token proves an earlier step was completed, not that the account is
  still in the owner's hands now.
- `rejects confirmation if re-authentication belongs to a different account`.
- `does not reveal a request to another user`: a request owned by someone else
  is "not found", never "forbidden", so the endpoint is not a way to test
  whether a request exists.
- `requires global override permission and audits successful overrides without
the reason`.

**Not yet built:** the eligibility rules, the hard-erasure use case and the
tombstone record (Issues 465, 466 and 468). The route is complete and
tested against the port; what runs behind it in production is whatever the
deployment supplies.

## 5. Retention: the promise about everything you did not erase

Most personal data is never the subject of an erasure request. It sits there
until somebody decides it should not. Retention is that decision, written down
and enforced.

The model ([`retention-policy.ts`](../../../packages/compliance/domain/retention-policy.ts),
[guide](../../privacy/retention-policies.md)) says: for a classification, in a
context, keep data this many days from this trigger, then take this action
(`anonymize`, `hard-delete` or `flag-for-review`). The unit tests in
[`retention-policy.spec.ts`](../../../packages/compliance/domain/retention-policy.spec.ts)
cover validation and resolution.

The interesting part is the
[`RetentionEnforcementJob`](../../../packages/compliance/infrastructure/jobs/retention-enforcement-job.ts),
because an unattended job that deletes data has to be wrong in safe directions
only:

- **It fails closed on legal holds.** `fails closed when the legal-hold check
throws and retries later`: if the hold store is down, nothing is deleted.
  Deleting under an unknown hold is irreversible; waiting is not.
- **It re-queues rather than mutates held records.** `leaves held records
untouched, logs them as requeued, and applies after release`.
- **It is idempotent and resumable.** `recovers when an apply completed before
its log entry was written` and `pages through every expired record using the
record id cursor`: a crash between the delete and the log write must not
  cause a second attempt to misbehave.

All are in
[`retention-enforcement-job.spec.ts`](../../../packages/compliance/infrastructure/jobs/retention-enforcement-job.spec.ts),
with a database-backed run in
[`tests/integration/retention-enforcement-job.spec.ts`](../../../tests/integration/retention-enforcement-job.spec.ts).

Legal holds are consulted through
[`RetentionLegalHoldGate`](../../../packages/compliance/application/ports/retention-enforcement.ts).
The job only asks "is this held?"; the rules for creating and releasing holds are not implemented yet, which is why the gate is a port.

## 6. Consent: a record of a promise, not a boolean

Consent is the part with no code on `main` yet, so this section is about the
design it must meet. Consent under the GDPR must be specific, informed and
withdrawable, and you must be able to _show_ what a person agreed to and when.
A `consented: true` column cannot do that. The roadmap (Issues 472 to 475)
instead models consent as an **append-only ledger**: each grant or withdrawal is
a new immutable record that must reference the policy-document version the
person consented to, and current state is "the latest record per purpose". That
is the same idea as the audit log in Phase 10, for the same reason: when the
privacy policy changes, history must not be rewritten to say people agreed to
text they never saw.

## 7. The surrounding pieces

**The DPIA**. Some processing is risky enough that the law wants the
analysis written down before launch. The
[template](../../privacy/dpia-template.md) and the
[worked example](../../privacy/dpia-identity-verification.md) for identity
verification show how, including recording a gap found while writing it.

**The admin dashboard**. Compliance staff need to see what is open
without querying the database, and the design question is how little to show
them. The [guide](../../privacy/admin-dashboard.md) explains the rule: list
views show triage fields only, the use case rebuilds each item from an explicit
allow-list so an adapter cannot widen it, and an unreadable panel says
`unavailable` rather than reporting an empty list that would read as "nothing is
open". Proven in
[`get-compliance-dashboard.spec.ts`](../../../packages/compliance/application/use-cases/get-compliance-dashboard.spec.ts)
(`strips fields a source returns beyond the triage summary`) and the route tests
in [`admin-dashboard.spec.ts`](../../../apps/api/src/routes/compliance/admin-dashboard.spec.ts).

**The coverage gate**. The compliance package is held to an enforced
coverage floor in [`vitest.config.ts`](../../../packages/compliance/vitest.config.ts)
and run in CI as its own step, following the Phase 02 pattern from Issue 037.
It matters more here than in most packages because an untested branch can mean
data kept past its retention period or an erasure that silently does nothing.

**The public API**. [`index.ts`](../../../packages/compliance/index.ts)
is the only entry other packages may import. A lint rule in
[`eslint.config.mjs`](../../../eslint.config.mjs) rejects deep imports such as
`@verixa/compliance/domain/...`, and
[`index.spec.ts`](../../../packages/compliance/index.spec.ts) runs the real lint
configuration to prove it, and lists the runtime exports so a new export has to
be chosen on purpose. It follows the boundary pattern from Issue 038; see
[package encapsulation](../domain-modeling.md#package-encapsulation-as-an-enforced-boundary-not-just-convention).

## Phase 10: the audit trail and the right to be forgotten

An append-only, tamper-evident audit log and a right to erasure are in
direct tension: one promises nothing is ever removed, the other that personal
data can be. Phase 24 does not hide the conflict.

- The audit package decided early that **retention there identifies, it does not
  delete**:
  [`retention-policy.ts`](../../../packages/audit/application/ports/retention-policy.ts)
  states that erasure "conflicts with append-only tamper evidence" and so
  "will arrive as a separate reviewed operation", expected to remove content
  while keeping an anchored digest and appending an explicit erasure entry. The
  use case, [`apply-audit-retention-policy.ts`](../../../packages/audit/application/use-cases/apply-audit-retention-policy.ts),
  returns a disposition field so a review is never mistaken for an action.
- The mechanism that makes tampering detectable, and so makes this hard, is
  described in [audit log integrity](../../security/audit-log-integrity.md).
- Compliance uses the audit trail rather than duplicating it: a governance
  override of an erasure is recorded as `erasure.override`, with only the request
  id and not the reason or the erased data, so the audit entry cannot itself
  become a place personal data is kept
  ([`erasure.ts`](../../../apps/api/src/routes/compliance/erasure.ts), tested by
  `requires global override permission and audits successful overrides without
the reason`).
- The tombstone is the intended resolution on the erasure side: a
  minimal record that an erasure happened, so the log can say what was removed
  without keeping what it was. It is not built yet.

## 8. Ports first: why the unfinished parts still compose

Look back at the state table. Legal holds, eligibility, hard erasure and consent
are not implemented, and the erasure API, the retention job and the dashboard
all work and are tested. That is not luck. Each depends on a **port**, a small
interface the application layer owns
([retention](../../../packages/compliance/application/ports/retention-enforcement.ts),
[dashboard](../../../packages/compliance/application/ports/compliance-dashboard.ts),
[erasure](../../../packages/compliance/application/erasure-workflow.ts)), and
tests run against fakes of it.

The benefit is that a rule owned by another issue can land later without
changing its callers. The cost is real: until an adapter exists, a deployment
that wires the port to nothing has a route that does nothing useful. The
dashboard states this in its own response (`unavailable: not-configured`)
instead of hiding it, which is the habit worth copying: **an unimplemented
dependency should be visible to the person using the system, not just to the
person who wrote it.**

## Putting it together: one person asks to leave

1. They submit an erasure request. The response says whether it is `eligible`,
   `deferred` or `denied` (section 4).
2. If eligible, they re-enter their password to confirm. Re-authentication
   binds the destructive step to the person, now.
3. The resolver lists every record about them across every context, and fails
   rather than return part of the list (section 2).
4. Erasure acts on that list by classification, and an audit entry records that
   it happened without recording what was removed (Phase 10 section).
5. Data that was not erased on request ages out under retention policy, with
   legal holds gating every action (section 5).
6. A compliance officer can see how many requests are open, deferred or held,
   and nothing about whose they are (section 7).

Steps 3 and 4 depend on the unbuilt parts, and the system is honest about it.

## Decisions to take away

- **One registry, many consumers.** Classification is decided once and read by
  export, erasure and retention, so they cannot disagree.
- **Fail closed where the action is irreversible.** An unreadable source, an
  unreachable hold store or an unclassified column stops the work instead of
  continuing with less information.
- **Erasure is a decision, then an action.** Eligibility comes first because
  deletion cannot be taken back.
- **Show less by default.** Even for administrators, a list shows what triage
  needs and no more.
- **Name the gaps.** A seam with a visible "not configured" is safer than a
  feature that appears to work.

## Further reading

[Data classification](../../privacy/data-classification.md) ·
[Data subject resolution](../../privacy/data-subject-resolution.md) ·
[Data export](../../privacy/data-export.md) ·
[Erasure workflow](../../privacy/erasure.md) ·
[Retention policies](../../privacy/retention-policies.md) ·
[Admin dashboard](../../privacy/admin-dashboard.md) ·
[DPIA template](../../privacy/dpia-template.md) ·
[Tamper-evident audit log tutorial](./build-tamper-evident-audit-log.md)
