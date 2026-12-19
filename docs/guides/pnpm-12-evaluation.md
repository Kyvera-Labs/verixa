# Evaluation: Upgrading pnpm 11 to pnpm 12 (#568)

## Decision: Defer Upgrade (Keep `pnpm@11.17.0` for Now)

Per Issue #568 ("Deciding _not_ to upgrade yet, with the reasons written here, is a valid way to close this"), Verixa **retains `pnpm@11.17.0`** in `package.json#packageManager` until the supply-chain, lockfile-gate, and Docker deployment checks can be verified end-to-end in CI and Docker.

## Reasons & Impact Assessment

1. **Supply-chain settings in `pnpm-workspace.yaml`:**
   - Verixa relies on `allowBuilds`, `strictDepBuilds: true`, `minimumReleaseAge: 4320`, `blockExoticSubdeps: true`, `trustPolicy: no-downgrade`, and `trustPolicyExclude`.
   - Any major pnpm upgrade requires empirical verification (against the live npm registry) that a newly published package younger than 3 days, an exotic subdependency, and a trust-downgraded package are still rejected rather than silently ignored.
2. **Lockfile integrity gate (`infra/ci/check-lockfile-integrity.mjs`):**
   - `SUPPORTED_LOCKFILE_MAJOR = "9"` explicitly pins lockfile major `9`. Upgrading pnpm without auditing lockfile format changes and updating `check-lockfile-integrity.mjs` tests would break CI pre-install checks or weaken validation.
3. **Docker build & `pnpm deploy` (`injectWorkspacePackages: true`):**
   - `apps/api/Dockerfile` depends on `pnpm deploy` with `injectWorkspacePackages: true` to build a symlink-free runtime bundle. Without a local Docker daemon in this environment, the Docker image build and SBOM release workflow cannot be verified prior to merging.

## Next Step When Re-Evaluating

When upgrading in a dedicated PR with Docker and CI runners available:

1. Verify `pnpm 12` changelog for `pnpm-workspace.yaml` supply-chain keys (`allowBuilds`, `strictDepBuilds`, `minimumReleaseAge`, `trustPolicy`, `blockExoticSubdeps`) and `injectWorkspacePackages` / `pnpm deploy`.
2. Update `SUPPORTED_LOCKFILE_MAJOR` and tests in `infra/ci/check-lockfile-integrity.mjs` if the lockfile format changes.
3. Prove `minimumReleaseAge` and `trustPolicy` rejection behavior and verify CI, Docker build, and SBOM workflows pass.
