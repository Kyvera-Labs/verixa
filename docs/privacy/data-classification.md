# Data classification

`@verixa/compliance` keeps one machine-readable registry of how every persisted
Prisma field may be disclosed. Compliance workflows read this registry instead
of deciding field by field whether a value is personal data. The taxonomy lives
in [`data-classification.ts`](../../packages/compliance/domain/data-classification.ts),
and the field table lives in
[`classification-registry.ts`](../../packages/compliance/infrastructure/classification-registry.ts).

## Taxonomy

`DataClassification` has four levels:

| Level        | Meaning                                                                 | Examples                                                                 |
| ------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `public`     | Safe to disclose without restriction.                                   | Organization slugs, permission keys, role names.                         |
| `internal`   | Operational data that is not intended for public disclosure.            | Record ids for shared resources, policy metadata, audit chain metadata.  |
| `sensitive`  | Personal or operational data that needs restricted access.              | Status values, timestamps, organization membership and MFA metadata.     |
| `restricted` | Direct identifiers or security material whose exposure is most harmful. | Email addresses, IP addresses, password hashes, token hashes, MFA seeds. |

Every field also records `personalData`. Classification and personal-data status
are deliberately separate concerns. `User.email` is both `restricted` and
personal data, while `Credential.passwordHash` is `restricted` and not personal
data for subject-access purposes. Subject-scope rules use the same distinction:
a password hash is never part of a subject's personal data merely because the
row belongs to them.

**Rejected alternative:** treating `restricted` as a synonym for personal data.
That would either export password hashes and token hashes in a subject-access
request or require every export caller to maintain an exception list for
security material. A separate boolean makes the legal question and the
disclosure question independently reviewable.

## Subject scopes

Personal fields also carry a `subjectScope` that controls how shared records are
filtered during an export:

- `direct` means the field describes the subject whenever the record has
  already been matched to them.
- `self-reference` means the value is a user id that belongs to the subject
  only when it equals the subject's id. For example, an organization's
  `ownerId` belongs to the owner, not to every member of the organization.
- `self-email` means the value is an email address that belongs to the subject
  only when it matches the subject's profile email. Invitations are shared
  between the inviter and the invitee, so the invitee's email must not appear
  in the inviter's export.

These rules are applied by the export domain, not by the registry lookup. The
registry remains the single source of truth for what a field is; the export
builder applies the ownership rules consistently to every traversal.

## Covered models and contexts

The registry classifies every scalar field in all 18 persisted Prisma models,
grouped into the compliance contexts `identity`, `credentials`, `mfa`,
`sessions`, `verification`, `authorization`, `governance`, and `audit`.

The taxonomy issue names four contexts (`identity`, `credentials`,
`verification`, and `governance`) as the minimum. The registry also includes the
four adjacent contexts because the later subject-resolution and export
workflows traverse all of them. Keeping one complete table avoids a split where
an export discovers a model that the classification registry does not know
about.

**Rejected alternative:** one registry table per bounded context. Each context
would know its own fields, but cross-context traversal would still need a
coordination layer and could silently miss a context that had not registered.
A single registry with a context label is queryable in both directions:
`classificationRegistry.get("User", "email")` answers model-plus-field lookup,
and `classificationRegistry.modelsInContext("audit")` answers traversal order.

## Completeness and startup failure

The default registry is built when the compliance package is imported. Loading
it performs three checks:

1. The generated Prisma client exposes scalar-field metadata for every model.
2. Every generated scalar field has exactly one classification entry.
3. No classification entry names a model or field that Prisma no longer has.

Any mismatch throws `ClassificationRegistryError` with the full list of
problems. The API composition root imports the package and exposes the loaded
registry, so an unclassified column stops the server before it accepts traffic
instead of failing later during an export or erasure request.

The schema file is also checked independently by
[`classification-registry.spec.ts`](../../packages/compliance/infrastructure/classification-registry.spec.ts).
That test parses `schema.prisma` and compares its scalar fields with the
registry, so a schema change that is not reflected in the generated Prisma
metadata still fails CI.

**Rejected alternative:** parsing `schema.prisma` at runtime. The schema file is
not shipped with a compiled deployment, and parsing Prisma's DSL in application
code would duplicate the compiler's work and create a second source of truth.
The generated `Prisma.*ScalarFieldEnum` metadata is the authoritative runtime
input; the schema parser stays in tests as an independent guard.

## Adding or changing a field

When a Prisma model gains a column:

1. Update `packages/database/prisma/schema.prisma` and regenerate the client
   with `pnpm db:generate`.
2. Add the field to `MODEL_DEFINITIONS` in
   `packages/compliance/infrastructure/classification-registry.ts` with an
   explicit classification, `personalData` value, and subject scope when it is
   personal data.
3. Run the compliance package checks and inspect the startup path if the field
   is shared between users.

The typed `defineModel` helper makes the new Prisma field a compile error until
the registry entry exists, and the runtime completeness check catches drift in
the generated client. See [user data export](./data-export.md) for how these
tags shape an Article 15/20 export.
