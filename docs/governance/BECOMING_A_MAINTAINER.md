# Becoming a maintainer

This guide describes how a contributor becomes a Verixa maintainer, what access a maintainer is
given, and the checklist the existing maintainers follow when they onboard someone. It is written
so that anyone can tell, from public information, how close they are to being asked.

## Why the criteria are written down

Verixa handles authentication, authorization and audit data. A maintainer can merge code into
`main`, approve security-sensitive workflow changes and approve Drips Wave applications, so the
project has to trust their judgement, not only their code. Unwritten criteria tend to reward
people the existing maintainers already know. Writing them down makes the path visible to
everyone and lets a contributor ask "what am I missing?" and get a concrete answer.

The rejected alternative was a points or contribution-count threshold that grants access
automatically. Counts reward volume, and a contributor who opens many small pull requests is not
necessarily one who reviews carefully. The criteria below are observable, but a maintainer still
has to agree that they are met.

## Criteria

A contributor is ready to be nominated when all of the following are true. Each one can be checked
from the repository's history.

1. **Merged work.** At least 8 merged pull requests over at least 3 months, across at least 2
   packages or areas (for example `packages/identity` and `infra/ci`). At least 2 of them change
   behaviour and add tests, not only documentation.
2. **Reviews.** At least 10 substantive reviews on other people's pull requests: comments that
   identify a bug, a missing test, a security concern or a scope problem, not only approvals.
3. **Clean history.** No pull request of theirs was closed for including malicious or obfuscated
   code, and none was reverted for bypassing a check.
4. **Process.** They have worked through the Drips Wave flow described in
   [CONTRIBUTING.md](../../CONTRIBUTING.md): applied for an issue, been assigned through Drips, and
   closed it with a linked pull request.
5. **Conduct.** No upheld report under the [Code of Conduct](../../CODE_OF_CONDUCT.md) in the
   previous 12 months.
6. **Account security.** Two-factor authentication is enabled on their GitHub account, and on their
   npm account if they are to publish packages.

## Nomination

Any maintainer can nominate a contributor by opening a private conversation with the other
maintainers that links the evidence for each criterion. The contributor can also ask to be
considered. The nomination is accepted when no maintainer objects within 7 days. If a maintainer
objects, they explain which criterion is not met, and that explanation is passed to the
contributor so they know what to work on.

## Access a maintainer receives

Access is granted in stages. A new maintainer starts with triage, and receives write access once
they have reviewed alongside an existing maintainer for a few weeks. Admin access is not part of
this process.

| Access                                             | System              | What it allows                                                                         |
| :------------------------------------------------- | :------------------ | :------------------------------------------------------------------------------------- |
| Triage role on `Kyvera-Labs/verixa`                | GitHub repository   | Label, assign and close issues and pull requests                                       |
| Write role on `Kyvera-Labs/verixa`                 | GitHub repository   | Push branches, review and approve, add pull requests to the merge queue                |
| Entry in `.github/CODEOWNERS`                      | GitHub repository   | Automatic review requests, and required approval, for the paths listed                 |
| `security-reviewed` and `no-issue` labels          | GitHub repository   | Release the Malware scan check for workflow changes; mark maintainer PRs with no issue |
| Code scanning and Dependabot alerts                | GitHub security     | Read, triage and dismiss alerts                                                        |
| Wave application approval                          | Drips               | Approve contributors' applications, which assigns them the GitHub issue                |
| Required reviewer on the `npm-publish` environment | GitHub Actions, npm | Approve a run of `publish-sdk.yml`, which publishes `@verixa/sdk`                      |
| Discussions moderation                             | GitHub Discussions  | Edit, lock, hide and delete discussion posts and comments                              |

## Onboarding checklist

The maintainer doing the onboarding works through this list and records each step in the private
nomination conversation.

- [ ] Confirm two-factor authentication is enabled on the contributor's GitHub account (and npm
      account, if they will approve publishes).
- [ ] **GitHub:** add them to the `Kyvera-Labs` organization with the Triage role on the
      repository.
- [ ] **GitHub:** after the shadowing period, raise the role to Write.
- [ ] **GitHub:** add them to `.github/CODEOWNERS` for the paths they will review, through a
      pull request so the change is reviewed like any other.
- [ ] **GitHub security:** give them access to code scanning and Dependabot alerts.
- [ ] **Drips:** add them as a maintainer of the Verixa Wave so they can review applications.
- [ ] **GitHub Actions and npm:** if they will approve releases, add them as a required reviewer on
      the `npm-publish` environment and to the npm organization that owns `@verixa/sdk`.
- [ ] **Discussions:** give them moderation rights in GitHub Discussions.
- [ ] Walk them through [SECURITY.md](../../SECURITY.md), the
      [malware incident record](../security/incidents/2026-10-polinrider.md) and the
      [release process](../guides/release-process.md).
- [ ] Announce the new maintainer in the project's Announcements discussion.

## Stepping down and inactivity

A maintainer can step down at any time by telling the other maintainers. A maintainer with no
reviews, merges or triage activity for 6 months is asked whether they want to continue; if they do
not reply within 30 days, their access is reduced to Triage. Access is removed in the reverse
order of the checklist above, and the `CODEOWNERS` change goes through a pull request.

Access is removed immediately, without waiting for a discussion, if an account is suspected of
being compromised. It can be restored once the account owner has secured it.
