# Launch social copy

Short-form variants of `ANNOUNCEMENT.md`, sized for common platform limits.
Same accuracy rule as the long form: no capability is claimed that the
repository does not have today, and the early status is stated, not buried.
Replace `&lt;repo-url&gt;` and `&lt;docs-url&gt;` at publish time.

## Short post (fits 280 characters)

> Announcing Verixa: open-source auth, authorization, identity and audit
> infrastructure in TypeScript — hash-chained audit log anchored to Stellar,
> decisions documented as ADRs, built to be read. Early and honest about it.
> &lt;repo-url&gt;

## Medium post (community forum / LinkedIn / Mastodon)

> Every team rebuilds the same identity plumbing under deadline pressure,
> and the security details are the first thing cut. Verixa builds it once,
> in the open: authentication, authorization, identity, verification and a
> hash-chained, Stellar-anchored audit log, in TypeScript, with every
> design decision recorded next to the code.
>
> It is early — login does not issue session tokens yet, anchoring is
> testnet — and the roadmap says so plainly. If you want to learn how an
> identity platform is built properly, or contribute to one, start with the
> five-minute quickstart: &lt;docs-url&gt;

## Forum / Hacker News style title and first comment

Title: `Verixa: open-source identity infrastructure with a Stellar-anchored audit log`

First comment:

> Verixa is a TypeScript monorepo (Clean Architecture, bounded contexts,
> lint-enforced layering) covering auth, authorization, identity,
> verification and audit logging. The piece we most want scrutiny on: audit
> entries are hash-chained and the head hash can be anchored to Stellar, so
> the log can be checked against a ledger the operator does not control.
> Current limits, stated up front: no session tokens from login yet,
> testnet anchoring, not production-hardened. ADRs record the rejected
> alternatives; disagreements welcome. &lt;repo-url&gt;

## Contributor call

> Verixa recognises documentation, review, design and triage alongside code
> — the work that keeps a project alive and usually goes unnamed. Issues are
> scoped with acceptance criteria, tutorials build each context step by
> step, and the quickstart is CI-verified. Come build identity
> infrastructure in the open: &lt;repo-url&gt;
