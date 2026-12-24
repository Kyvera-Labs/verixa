# Release Process

Verixa uses [`semantic-release`](https://semantic-release.gitbook.io/) configured in `.releaserc.json` and executed by `.github/workflows/semantic-release.yml` to automate versioning, git tagging, and GitHub Release creation.

## Cutting a release

Releases are **manual**: a maintainer runs **Actions -> Semantic release -> Run workflow** on `main`. The `dry_run` input defaults to on, so the first run only prints the computed version and notes; run it again with `dry_run` off to publish.

It does not run on every push to `main`. That would publish a release for every merge, and since `deploy.yml` follows the `Release` workflow, it would also try to deploy each one. semantic-release and its plugins are root devDependencies installed from the lockfile, not fetched with `npx`, so they pass the same supply-chain checks as everything else.

## Semantic Versioning as a Communication Contract

Semantic Versioning (`MAJOR.MINOR.PATCH`) is a contract with downstream consumers, not an arbitrary counter. Deriving version bumps deterministically from [Conventional Commits](conventional-commits.md) keeps that contract honest at scale because no human has to guess whether a batch of commits contains a breaking change or a feature:

| Commit header / footer                                             | Release bump    | Example            |
| ------------------------------------------------------------------ | --------------- | ------------------ |
| `fix:`, `perf:`, `revert:`                                         | Patch (`0.0.x`) | `1.2.3` -> `1.2.4` |
| `feat:`                                                            | Minor (`0.x.0`) | `1.2.3` -> `1.3.0` |
| `feat!:`, `fix!:`, or `BREAKING CHANGE:` footer                    | Major (`x.0.0`) | `1.2.3` -> `2.0.0` |
| `docs:`, `chore:`, `test:`, `refactor:`, `ci:`, `build:`, `style:` | No release      | —                  |

## Configuration

`.releaserc.json` configures three plugins on the `main` branch:

1. **`@semantic-release/commit-analyzer`** (`conventionalcommits` preset): inspects commits since the last tag and determines the next bump (`major`, `minor`, `patch`, or none).
2. **`@semantic-release/release-notes-generator`** (`conventionalcommits` preset): generates structured release notes grouped by commit type.
3. **`@semantic-release/github`**: creates the annotated git tag (`vX.Y.Z`) and publishes the GitHub Release.

When a maintainer pushes the tag `vX.Y.Z`, the `sbom` job in `.github/workflows/release.yml` generates and attaches the CycloneDX SBOM for that exact locked commit. A tag created by the Semantic release workflow uses its `GITHUB_TOKEN`, which by GitHub design does not start other workflows, so to attach the SBOM, re-push that tag from a maintainer account (`git push origin :refs/tags/vX.Y.Z && git push origin vX.Y.Z` after fetching it).

## Dry-Run Verification

To preview what `semantic-release` would compute without tagging or publishing:

```bash
pnpm run release:dry-run
```

On a fixture commit history containing `fix:`, `feat:`, and `feat!:` / `BREAKING CHANGE:` commits, `--dry-run` prints the analyzed commits, the computed next version, and the generated release notes without mutating git tags or GitHub state.

## Community announcements

`.github/workflows/release-announcement.yml` turns a GitHub Release's notes into a community announcement for the [Announcements category](https://github.com/Kyvera-Labs/verixa/discussions/categories/announcements). It runs only by hand: tags and releases that semantic-release creates with `GITHUB_TOKEN` do not trigger other workflows.

Posting needs GitHub Discussions enabled on the repository (**Settings > General > Features > Discussions**) with a category named **Announcements**. Drafting works without them.

### Why publishing is a separate step

GitHub Discussions have no draft state. Creating a discussion publishes it and notifies everyone watching the repository, so the workflow never posts unless a maintainer asks it to. The generated text is accurate, because it comes straight from the release notes, but an announcement still benefits from a person deciding what to emphasise, adding migration context for a breaking change, and checking the tone.

### Process

1. Run **Actions > Semantic release** to tag the release and create its GitHub Release and notes. The **Release** workflow attaches the SBOM.
2. Run **Actions > Release Announcement** with `tag` set to the new tag (for example `v1.4.0`) and `post` left off. The `draft` job writes the announcement to the job summary and uploads it as the `release-announcement` artifact.
3. Review the draft. Edit the text if needed, then either:
   - run the workflow again with `post: true`, which publishes the generated text in Announcements, or
   - create the discussion by hand from the edited draft.

Only the `post` job has `discussions: write`, and it runs only when `post` is `true`.

### What the draft contains

- **Breaking changes**, with a note that upgrading may require changes
- **New features**
- **Bug fixes**
- **Performance**
- Links to the full release notes, the contributing guide and the repository

Sections with no entries are left out.

### Running it locally

```bash
gh auth login
RELEASE_TAG=v1.4.0 ANNOUNCEMENT_FILE=announcement.md pnpm exec tsx scripts/release/draft-announcement.ts
```

This prints the draft and writes it to `announcement.md`. It posts nothing unless `POST_ANNOUNCEMENT=true` is also set. The script calls `gh` without a shell and passes the title and body as GraphQL variables, so release text cannot break the query.

## Why `semantic-release` (and Rejected Alternatives)

- **Rejected alternative: manual `npm version` / hand-edited changelogs.** Manual bumps are error-prone, easily forgotten under time pressure, and decouple the version number from the actual commit history.
- **Rejected alternative: Changesets.** While Changesets works well for independently published npm libraries, Verixa ships as a unified platform release from `main` where PR titles are already enforced as Conventional Commits by `.github/workflows/commitlint.yml`. Requiring a separate changeset markdown file per PR adds contributor friction without adding signal.
- **Rejected alternative: fully automated announcements.** Posting every release automatically would remove a manual step but also the review before something public goes out. A maintainer choosing what to emphasise is the point of the step.
