# DPIA: identity verification

This is the [DPIA template](./dpia-template.md) applied to the identity
verification workflow in `packages/verification`. It exists as a reference for
how to fill the template in: what "reference the system" looks like, how to
separate a control the code provides from one the deployer must supply, and how
a residual risk gets written down when it cannot be reduced here.

> **Illustrative, not an approval.** This assessment describes Verixa as a
> platform. The controller is whoever deploys it, and the legal basis, the choice
> of verification provider and the evidence store are theirs to decide. The
> sign-off in section 7 shows the shape of the record; it is not anyone's actual
> sign-off. This is engineering guidance, not legal advice.

## 1. Summary

Identity verification asks a person to prove who they are to an organisation, by
submitting evidence such as a government ID or a selfie, and records a reviewer's
decision. It is the most sensitive processing in the platform, and it meets three
of the five [DPIA triggers](./dpia-template.md#when-to-conduct-one): it can involve
biometric and government-identity data, it produces a decision with significant
effect on the person (they are or are not verified), and it can involve a
third-party provider.

**Conclusion: proceed with conditions.** The case record, its state machine and its
tenant isolation are implemented and tested in this repository. The evidence
bytes, their encryption at rest, the provider contract and the consent record are
not, and they carry the highest-severity risks. Three of the eleven risks below
remain `high` until the deployer supplies those controls (see the table in
sections 4 and 5).

| Field            | Value                                                                      |
| ---------------- | -------------------------------------------------------------------------- |
| Processing       | Identity verification (KYC-style) request, evidence and review             |
| Owner            | Operator's product owner for the verifying organisation (role, not person) |
| Assessed version | `main` as of the Phase 24 compliance work                                  |
| Next review      | Before any evidence store or provider adapter is enabled in production     |

## 2. Description of the processing

**Purpose.** Establish, to the standard an organisation requires, that a person is
who they claim to be, and keep an auditable record of the decision.

**Data subjects.** Users who submit a verification request. Reviewers are a second
group: their identifiers appear on the case as assignee and decider
(`assignedReviewerId`, `decidedByReviewerId`), so they are data subjects of the
same record.

**Data items and classification.** The persisted case is the `VerificationRequest`
model, classified field by field in the
[classification registry](../../packages/compliance/infrastructure/classification-registry.ts)
and the [Prisma schema](../../packages/database/prisma/schema.prisma):

| Field                                       | Classification | Why it is not lower                                                    |
| ------------------------------------------- | -------------- | ---------------------------------------------------------------------- |
| `subjectUserId`                             | `restricted`   | Direct link from the case to a person                                  |
| `assignedReviewerId`, `decidedByReviewerId` | `restricted`   | Links a named reviewer to a decision about a named person              |
| `decisionNote`, `needsMoreInfoNote`         | `restricted`   | Free text written by a reviewer; can contain anything about the person |
| `type`, `status`, `decision`, timestamps    | `sensitive`    | A person's verification outcome is itself personal data                |

Evidence (ID scan, selfie, proof of address) is modelled by the
[`Evidence`](../../packages/verification/domain/entities/evidence.ts) entity.
It holds `storageRef` (an opaque pointer) and a SHA-256 `checksum`, **never the
bytes**. No `Evidence` table exists in the Prisma schema yet, so evidence
persistence and the byte store are the deployer's to provide.

**Data flow.**

1. The subject submits a request. A `VerificationRequest` starts in
   `pending_evidence` ([status machine](../../packages/verification/domain/value-objects/verification-status.ts)).
2. Evidence is stored by an adapter the deployer supplies; the domain records only
   the pointer and checksum. _(Trust boundary: Verixa to evidence store.)_
3. An automated check may run through a
   [`VerificationProvider`](../../packages/verification/application/ports/verification-provider.ts).
   _(Trust boundary: Verixa to third-party provider; evidence or derived data
   leaves the platform here.)_ The bundled
   [`ManualReviewProvider`](../../packages/verification/infrastructure/providers/manual-review-provider.ts)
   sends nothing outside the platform.
4. A reviewer claims the case from the queue, which is a time-bounded lease
   rather than a lock, and approves, rejects or asks for more information
   ([use cases](../../packages/verification/application/use-cases/)).
5. A terminal decision is recorded with the reviewer and a mandatory rationale,
   and a `VerificationDecided` event is published.

**Recipients and processors.** Reviewers in the subject's own organisation; the
operator's evidence store; the verification provider if one is configured. The
provider and the store are processors and need a data processing agreement.

**Retention.** Configured per classification and context through the
[retention policy model](./retention-policies.md) and applied by the
[enforcement job](../../packages/compliance/infrastructure/jobs/retention-enforcement-job.ts).
The verification package ships a
[`VerificationRetentionTarget`](../../packages/verification/infrastructure/verification-retention-target.ts)
that offers only _decided_ requests past the cutoff and supports `delete` and
`archive` but refuses `anonymize`, because a verification record means nothing
without its subject. No default period is set in the repository; the operator
chooses one (risk R9).

**Legal basis (assumed).** For regulated KYC, Article 6(1)(c) (legal obligation);
otherwise Article 6(1)(f) (legitimate interests) or 6(1)(a) (consent). If the
provider performs facial matching, that is biometric data processed to identify a
person and Article 9(1) applies, so an Article 9(2) condition (typically explicit
consent) is also needed. The operator decides and records this.

## 3. Necessity and proportionality

**Is each data item needed?** The case record holds identifiers, status and
decision, and nothing else: no document contents, no extracted fields, no
provider raw output. That is deliberate. The reviewer needs the evidence to
decide; the _case_ needs only the outcome and who decided it. Keeping the bytes
out of the database also means the high-severity data is concentrated in one
store with one set of controls, instead of copied into rows, backups and logs.

**Is there a less intrusive way?** Two alternatives were considered.

- _Store extracted fields (name, date of birth, document number) on the case so
  reviewers need not reopen the document._ Rejected: it duplicates the most
  sensitive data into the relational store and widens every backup, export and
  erasure to cover it. The cost is that a reviewer re-reads the document for each
  case.
- _Delete evidence the moment a decision is made._ Not adopted as a default
  because many regulated operators must keep evidence for an audit period, and a
  hard-coded deletion would put the platform in conflict with their obligation.
  The mechanism is retention policy, so the operator sets the period (or zero).

**Kept no longer than necessary?** Only if the operator configures retention, and
the repository sets no default. See R9.

**Data-subject rights.** Access and portability: `VerificationRequest` is a
classified model, so it is included by the
[export use case](../../packages/compliance/application/use-cases/export-user-data.ts)
once a source is registered ([data export](./data-export.md)). Erasure:
[erasure workflow](./erasure.md), which defers or denies when a retention
obligation applies. Consent: not implemented on `main` at the time of writing
(R8).

## 4 and 5. Risk assessment, mitigations and residual risk

Severity is judged by harm to the person. Ratings use the template's scale.
Residual ratings count only controls whose status is `implemented`.

| ID  | Risk to the data subject                                                                      | Inherent | Control                                                                                                                                                                                                                                                                                                       | Status      | Residual |
| --- | --------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | -------- |
| R1  | Leak of ID or selfie enables identity fraud against the person for years                      | high     | Evidence is a pointer, never in the database ([`Evidence`](../../packages/verification/domain/entities/evidence.ts)). Encryption at rest, access policy and object immutability are the evidence store's                                                                                                      | deployer    | high     |
| R2  | Another organisation's reviewer reads the person's case                                       | high     | Row-level security with `FORCE`, scoped by `app.current_organization_id` ([migration](../../packages/database/prisma/migrations/20260928120000_add_verification_requests/migration.sql)); [multi-tenancy guide](../security/multi-tenancy.md)                                                                 | implemented | low      |
| R3  | A decision about the person is altered, e.g. rejected to approved                             | high     | Explicit state machine with terminal states ([status](../../packages/verification/domain/value-objects/verification-status.ts)); mandatory decider and rationale                                                                                                                                              | implemented | medium   |
| R4  | The change in R3 happens and no one can show it                                               | medium   | `VerificationDecided` is published, and the [audit log](../security/audit-log-integrity.md) is tamper-evident, **but the composition root does not subscribe the audit log to this event**, so decisions are not recorded there yet                                                                           | planned     | medium   |
| R5  | Evidence or derived data is mishandled by the third-party provider                            | high     | Provider is a port; manual review sends nothing out. Contract, data processing agreement and transfer basis are the operator's                                                                                                                                                                                | deployer    | high     |
| R6  | A reviewer views cases they have no reason to view                                            | medium   | Cases are claimed through a lease queue, one reviewer at a time ([claim use case](../../packages/verification/application/use-cases/claim-next-review-case.ts)); the reviewer permission is checked on every queue route ([routes](../../apps/api/src/routes/verification.ts)). No per-view access log exists | implemented | medium   |
| R7  | Free-text decision notes record more than is needed (health, ethnicity, opinions)             | medium   | Notes are classified `restricted` so they are included in export and subject to erasure. Nothing limits their content                                                                                                                                                                                         | implemented | medium   |
| R8  | Biometric processing happens without a valid, withdrawable consent where consent is the basis | high     | Consent records and withdrawal are not on `main`                                                                                                                                                                                                                                                              | planned     | high     |
| R9  | Data is kept indefinitely because no retention period was ever set                            | medium   | Retention policy model and fail-closed enforcement job exist. No default period; the job acts only on configured policy                                                                                                                                                                                       | implemented | medium   |
| R10 | An erasure request is ignored or half-done, leaving the case or evidence behind               | medium   | The resolver fails closed and returns no partial manifest ([resolver](../../packages/compliance/application/data-subject-resolver.ts)); the erasure route defers or denies against retention. Evidence erasure needs the store                                                                                | implemented | medium   |
| R11 | Re-identification: a "deleted" or archived case still points at the person                    | low      | `anonymize` is refused for this model; `delete` removes the row. `archive` keeps it and so keeps the link                                                                                                                                                                                                     | implemented | low      |

### Reading the table

**R1, R5 and R8 are `high` and stay `high`.** They are the biometric and
third-party risks, and none of their controls live in this repository. They are
not failures of the platform; they are the deployment checklist. Enabling an
evidence store or a provider adapter without them is the change that should
trigger the next review.

**R2 is the strongest control and shows what "implemented" means.** It is a
database policy, not a convention in application code, and `FORCE ROW LEVEL
SECURITY` is what makes it bind the table owner, which is who the application
usually connects as. The migration comment records that a Postgres superuser
still bypasses it, so the application must not connect as one.

**R4 is a real gap found while writing this assessment.** The threat model for
verification ([threat-model-verification](../security/threat-model-verification.md))
states that every transition is captured in the audit log. The event exists and
the audit log exists; the wiring between them was not found in the composition
root. This DPIA records it as `planned` rather than assuming the threat model's
intent is the current behaviour. That is the practical reason the template
counts only demonstrable controls.

**R11 shows why `archive` is not erasure.** Archiving preserves the record and its
link to the person, so it satisfies a retention schedule, not an erasure request.
Both are "post-expiry actions", and conflating them is a common way to believe
data is gone when it is not. See also
[soft delete is not erasure](../guides/database.md#soft-delete-is-not-erasure).

## 6. Consultation

Illustrative: security review informed R1, R2 and R5 through the verification
threat model; the DPO, reviewers and subject representatives have not been
consulted because this is a platform-level example rather than a live deployment.
A real DPIA states who was consulted and what they said.

## 7. Sign-off (example)

| Role                    | Decision                                                              | Date |
| ----------------------- | --------------------------------------------------------------------- | ---- |
| Processing owner        | Proceed once R1, R5 and R8 controls exist; R4 wired before production | n/a  |
| Data protection officer | _Not given: example document_                                         | n/a  |
| Residual-risk acceptor  | R3, R4, R6, R7, R9, R10 accepted for pilot; R1, R5, R8 not accepted   | n/a  |

R1, R5 and R8 are unaccepted on purpose: they are `high`, so under Article 36 a
deployment that cannot reduce them must consult the supervisory authority before
processing. Showing a sign-off that declines some risks is the point of the
example; a table where everything is accepted tells the reader nothing.

## 8. Review triggers

Re-assess when: an evidence store or provider adapter is enabled; consent
tracking lands; the audit subscription in R4 is wired; a `VerificationRequest`
field is added; retention is first configured; or after any incident involving
verification data.

## What this example is trying to teach

- Link every control to code, a migration or a test, so the claim can fail.
- Say plainly when a control is the deployer's, and leave the rating high.
- Treat a gap you find while writing the DPIA as a finding (R4), not an
  embarrassment to smooth over.
- Rate severity by what happens to the person, which is why a leaked ID stays
  `high` however well the database is isolated.
