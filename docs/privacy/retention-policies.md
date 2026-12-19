# Retention Policies

Retention policy enforcement is the scheduled half of Issue 469's policy model:
policies define how long a data classification may be kept and what should
happen once that period ends, and `RetentionEnforcementJob` makes those
declarations act on records. The job lives in
`packages/compliance/infrastructure/jobs/retention-enforcement-job.ts`.

## Enforcement

Each bounded context exposes its own records through a `RetentionTarget` port
(`packages/compliance/application/ports/retention-enforcement.ts`). A target
names one context, model, and data classification, reports records past a
policy's trigger plus retention period, and applies post-expiry actions only to
its own data. Compliance never reads another context's tables.

For each target, a run:

1. Resolves the effective policy for the target's classification and context
   through `RetentionPolicyCatalog.resolve`. A `RetentionPolicySet` from Issue
   469 satisfies this port structurally, including context-level overrides. A
   target with no resolved policy is left alone.
2. Refuses a policy with an invalid period, trigger, or action, or an action
   outside the target's `supportedActions`, logging a refused entry for the
   target (`recordId: "*"`) instead of touching records.
3. Computes the cutoff, `now - periodDays`, and asks the target for records
   whose policy trigger occurred at or before that cutoff. `findExpired`
   excludes records whose requested action already completed. Pages are
   ordered by `recordId` and use a record-id cursor, so a large or held backlog
   cannot starve records later in the scan.
4. Skips a record when the append-only action log already records the action
   as `applied` or `already-applied`.
5. Asks the legal-hold gate about the record before every action. A held record
   is left untouched and logged as `requeued` with its hold id and reason when
   supplied.
6. Applies the policy's action through the target and logs the outcome.

The three actions carry different obligations:

- `anonymize` irreversibly removes identifying data while keeping the
  referential row. This is the right action when order history or an audit
  relationship must survive after the person is no longer identifiable.
- `hard-delete` removes the record entirely and is only safe where no
  referential or audit obligation requires a tombstone.
- `flag-for-review` marks the record for a human. It intentionally does not
  destroy data when retention and erasure rules conflict or the business
  context is ambiguous.

### Legal holds re-queue instead of mutating

The job consults `RetentionLegalHoldGate` and never calls `apply` for a held
record. The `requeued` log entry records why enforcement was suspended, while
leaving the action uncompleted; the unchanged record is still offered by the
target on later runs. Once the hold is released, the next run applies the
policy action and marks it complete.

If the gate throws, the job records a failure and leaves the record pending.
That is a deliberate fail-closed rule: an unavailable hold store must never be
mistaken for "no hold" on a destructive action. The next run retries it.

### Idempotency

Running the job twice, or rerunning it after a crash, must not double-apply an
action. There are three layers:

- A target's `findExpired` contract omits records whose requested action has
  already completed. A record anonymized just before a crash that lost the log
  entry is therefore no longer offered.
- A target's `apply` is idempotent. If a non-conforming or racing target does
  offer a completed record again, `apply` returns `already-applied` and changes
  nothing.
- The action log skips records already recorded as `applied` or
  `already-applied` without consulting the hold gate or target. Entries with
  outcomes `requeued`, `refused`, or `failed` do not count as completed, so that
  work is retried on the next run.

### Scheduling: the cron entry point

There is no job-scheduling service in Phase 18, so the job holds no timer of
its own. `RetentionEnforcementJob.run(now)` is the cron entry point. Wire the
job once in the application's composition root with the configured policies,
context targets, legal-hold gate, and action-log adapter, then have cron invoke
the command that calls `run()`:

```ts
const job = new RetentionEnforcementJob(policySet, retentionTargets, legalHoldGate, actionLog);

// Called by the cron runner. A rejected promise exits non-zero so cron
// surfaces failures instead of silently skipping a run.
const summary = await job.run(new Date());
```

```cron
*/15 * * * * cd /srv/verixa && ./ops/run-retention-enforcement.sh
```

The exact command is deployment-specific; the invariant is that a process
calls `run(now)` and exits non-zero when it rejects. `batchSize` (default 100)
and `maxBatchesPerTarget` (default 100) bound the work of one invocation, and
the next cron tick continues from the updated state. A single run does not need
to finish a backlog.

### Rejected alternatives

- **An in-process `setInterval` or a cron library inside this package.** It
  would duplicate timers per API replica, keep the process alive, and require a
  distributed lock to avoid duplicate scans. Keeping the job timer-free and
  invoking it from one external cron entry point adds no dependency and makes
  each invocation independently recoverable. If the project introduces shared
  scheduler infrastructure later, it only needs to call `run()`.
- **Compliance reading context repositories directly.** That is simpler for
  the job, but it breaks the bounded-context boundary already enforced for
  data-subject resolution. Context-owned targets keep schema changes inside the
  context that owns the data.
- **Implementing the policy model and legal-hold rules here.** Issue 469 owns
  policy validation and Issue 465 owns erasure eligibility/legal-hold checks.
  The job depends on narrow ports: a `RetentionPolicySet` structurally matches
  `RetentionPolicyCatalog`, and the legal-hold implementation supplies
  `RetentionLegalHoldGate`. Rechecking basic policy sanity and action support
  in the job is defense in depth, not a second policy model.
- **Failing open when the legal-hold gate is unavailable.** Applying the
  retention action on a gate error would make an outage look like permission to
  delete held data. Failing closed leaves the record pending and visible as a
  failure.
- **A separate retry queue for held records.** A queue would duplicate pending
  state alongside the target and could drift when a hold is released. Leaving
  the record uncompleted means the target remains the source of truth, while
  the `requeued` log entry and cursor pagination keep held records observable
  without letting them starve the scan.
- **Treating `flag-for-review` as a no-op after logging.** Marking the record
  through the target is what prevents the next run from flagging it again and
  what makes the review queue reflect reality.

## Verification

Unit tests in
[`packages/compliance/infrastructure/jobs/retention-enforcement-job.spec.ts`](../../packages/compliance/infrastructure/jobs/retention-enforcement-job.spec.ts)
cover policy resolution, all three actions, refusal paths, cursor pagination,
held-record requeue and release, legal-hold failure, apply failures, and
idempotent reruns. The multi-context integration test in
[`tests/integration/retention-enforcement-job.spec.ts`](../../tests/integration/retention-enforcement-job.spec.ts)
runs the job end to end against in-memory context targets and hold gate,
including each post-expiry action, legal-hold skip/re-queue/release, and a
repeat run with no repeated side effects.
