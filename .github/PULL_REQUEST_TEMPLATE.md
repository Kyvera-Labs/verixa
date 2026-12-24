## Linked issue

<!-- Write "Closes #N" on its own line, where N is the issue you were assigned.
     The "Wave issue link" check requires it: the issue must be open, assigned to you,
     and have a complexity label. See CONTRIBUTING.md, "Working on a Drips Wave issue". -->

## Description

<!-- What does this PR change, and why? -->

## Testing notes

<!-- How did you verify this? Which commands did you run (pnpm test, pnpm lint, ...)?
     Paste the output of the new tests. For HTTP changes, include a request/response example.
     Include anything a reviewer should manually check that automated tests don't cover. -->

## Checklist

- [ ] I was assigned the linked issue before starting, and this PR meets every acceptance criterion in it
- [ ] Nothing outside the issue's scope is changed (no unrelated refactors, formatting or dependency upgrades)
- [ ] `pnpm build && pnpm lint && pnpm typecheck && pnpm test` all pass locally
- [ ] Documentation updated (README/docs/guides) if behavior or setup changed
- [ ] Snapshot diffs (`__snapshots__/*.snap`) reviewed and explained in the description, or none changed ([why](../docs/guides/testing/snapshot-testing.md#reviewing-a-snapshot-diff))
- [ ] Commit messages follow [Conventional Commits](../docs/guides/conventional-commits.md)
- [ ] Time and randomness in application code use an injected clock/RNG; no unreviewed direct `Date.now()` or `Math.random()` calls
- [ ] I have read and follow the [Code of Conduct](../CODE_OF_CONDUCT.md)
