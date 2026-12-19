# Performance regression gate

Correctness has tests that fail when behavior drifts. Performance needs the
same kind of gate, or the query, pooling, and caching improvements from Phase 23
quietly erode until a latency problem is visible only in production.

This repository enforces p95 latency for the core repository benchmark against
a stored baseline. The gate lives in `.github/workflows/performance-gate.yml`
and compares benchmark output with `infra/ci/benchmark-baseline.json` using
`infra/ci/compare-benchmark-baseline.ts`.

## What runs

1. A fresh `postgres:16-alpine` service container is created for the job.
2. `pnpm db:migrate:deploy` applies every migration to the empty database.
3. `pnpm db:benchmark` runs the Issue 059 benchmark with `BENCH_ITERATIONS=200`
   and `BENCH_WARMUP=20`, writing `benchmark/current.json`.
4. `pnpm perf:benchmark-gate check` compares each operation's p95 against the
   stored baseline and prints a diff table plus per-failure lines.
5. `benchmark/current.json`, `benchmark/report.json`, and the baseline are
   uploaded as the `benchmark-results` artifact, even when the gate fails.

The benchmark covers the hot `UserRepository` operations:

- `UserRepository.save (insert)`
- `UserRepository.findById`
- `UserRepository.findByEmail`
- `UserRepository.existsByEmail`
- `UserRepository.save (update)`

Issue 450's k6 load-test scenario library is not part of this repository yet
(its dependency track is still open). When it lands, any scenario that emits
the same `schemaVersion: 1` JSON with an `operation`/`p95` result can be added
to this comparison without changing the threshold rules. This document does
not claim coverage that does not exist.

## When it runs

The workflow is deliberately not triggered by every pull request. Database
benchmarks cost runner minutes and are sensitive to concurrent load, so running
them on every PR would produce noise instead of signal.

It runs when:

- **Schedule:** nightly at `03:17 UTC` on the default branch.
- **Manual:** `workflow_dispatch` to check a branch or rerun after runner noise.
- **Pull request label:** a PR labelled `performance` (the `labeled` event, and
  later pushes while the label remains attached).

To gate a performance-sensitive PR, add the `performance` label. The workflow
has read-only repository permissions and does not comment on the PR; its check
result and uploaded artifact carry the report.

## Threshold and diff report

The gate compares **p95 latency** per operation. p95 is the metric the gate
enforces because a mean hides the tail that users actually experience. p50 and
p99 are still recorded in the JSON artifact and report for context.

An operation regresses when:

```text
current p95 > max(baseline p95 × (1 + tolerancePercent / 100), baseline p95 + minDeltaMs)
```

The committed baseline currently uses:

- `tolerancePercent: 100` — a p95 more than twice the baseline fails.
- `minDeltaMs: 5` — differences under 5 ms are treated as noise.

Both parameters are stored in `infra/ci/benchmark-baseline.json`, so a future
baseline update can tighten them with evidence without changing the workflow.
The absolute floor matters for this benchmark: a local Postgres lookup can sit
around 1–3 ms, where a 1–2 ms scheduling pause is a large percentage but not a
meaningful regression. The percentage takes over once an operation is slow
enough that a relative regression is real.

The comparator prints a markdown table with baseline p95, limit, current p95,
percentage change, and status, and exits with:

- `0` — every baseline operation is within its threshold (new unbaselined
  operations are reported but do not fail).
- `1` — an operation regressed, or an operation with a baseline was not
  measured. A missing operation fails so coverage cannot silently disappear
  from the gate.
- `2` — arguments, baseline, or current results are missing or malformed. A
  gate that cannot read its input never passes.

Every failure is also written to stderr with the operation name, current p95,
limit, baseline, and percentage change. The same table is appended to the
GitHub job summary, and the JSON report records every status and delta.

## Baseline artifact update process

The baseline is committed at `infra/ci/benchmark-baseline.json`. It is not
mutated automatically by scheduled runs: a baseline that follows every run
would absorb regressions instead of catching them.

### Update from a known-good CI run (preferred)

1. Run the `Performance gate` workflow on `main` (nightly or via
   `workflow_dispatch`) and confirm it succeeds.
2. Download the `benchmark-results` artifact from that run and keep
   `current.json`.
3. Regenerate the baseline from that artifact:

   ```bash
   pnpm perf:benchmark-gate update \
     --current benchmark/current.json \
     --baseline infra/ci/benchmark-baseline.json \
     --source "Measured on GitHub Actions ubuntu-latest, PostgreSQL 16, Node 22, 200 iterations / 20 warm-up"
   ```

   Add `--tolerance-percent <n>` or `--min-delta-ms <n>` only when the change
   is justified in the PR description.

4. Review the baseline diff. Keep only changes that reflect a deliberate,
   verified performance change or a documented threshold adjustment.
5. Open a PR containing the baseline change and its provenance. Do not combine
   a baseline update with a code change that regresses p95 in the same PR
   unless the PR explains why.

### Update from a local measurement

```bash
docker compose up -d postgres
pnpm db:migrate:deploy
BENCH_OUTPUT_FILE=benchmark/current.json pnpm db:benchmark
pnpm perf:benchmark-gate update \
  --current benchmark/current.json \
  --baseline infra/ci/benchmark-baseline.json \
  --source "Local measurement: <CPU>, <RAM>, <Postgres version>, <date>"
```

Local numbers are not directly portable to a shared CI runner. If you update
from a laptop, record the hardware and database version in `source`, keep the
threshold broad enough for runner variance, and replace the baseline with a
runner measurement when one is available. The initial committed baseline was
measured against a fresh PostgreSQL 16.16 instance with 200 iterations and 20
warm-up runs; its `source` field says so.

The `update` command preserves an existing baseline's tolerance and floor when
those flags are omitted, so a routine refresh only changes the measured
latencies.

## Verify locally

The comparator is independent of the database and can be dry-run against any
benchmark artifact:

```bash
pnpm perf:benchmark-gate check \
  --baseline infra/ci/benchmark-baseline.json \
  --current benchmark/current.json \
  --report benchmark/report.json
```

To check the gate's own behavior without changing committed files:

```bash
# Should exit 2: action file does not exist
pnpm perf:benchmark-gate check --baseline missing.json --current benchmark/current.json
```

`tests/ci/benchmark-gate.spec.ts` covers pass, injected regression, missing
operation, malformed input, summary/report output, baseline update, and the
workflow trigger/database/artifact configuration.

## Judgement calls and rejected alternatives

- **Rejected: run on every pull request.** Benchmark cost and concurrent-run
  noise would make the gate flaky enough that people learn to ignore it. Label
  and schedule triggers keep the gate meaningful while still allowing a
  performance-sensitive PR to opt in.
- **Rejected: auto-commit or auto-push a new baseline.** Automatic updates can
  absorb a regression into the baseline before anyone reviews it. Updating the
  baseline is a deliberate reviewed change with a provenance note.
- **Rejected: compare only percentages.** At sub-5 ms latencies, a tiny
  scheduling pause is a huge percentage. Combining a relative tolerance with an
  absolute noise floor catches large regressions without failing on jitter.
- **Rejected: let a missing baseline operation pass.** Removing a benchmark
  from the script would otherwise silently remove its coverage. A baseline
  operation that is not measured fails the gate.
- **Rejected: merge this with the test-suite duration budget.**
  `infra/ci/perf-budget.ts` measures how long the test suites take for
  contributors; this gate measures database query latency. They answer
  different questions and have separate baselines and failure messages.
