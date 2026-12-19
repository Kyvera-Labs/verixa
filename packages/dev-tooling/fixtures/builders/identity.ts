import {
  DisplayName,
  Email,
  Organization,
  PersonName,
  User,
  type UserId,
} from "@verixa/identity";
import { createId, Result } from "@verixa/shared-kernel";

let identitySequence = 0;

function nextSequence(): number {
  identitySequence += 1;
  return identitySequence;
}

function unwrapOrThrow<T>(result: Result<T, Error>, context: string): T {
  if (Result.isErr(result)) {
    throw new Error(`${context}: ${result.error.message}`);
  }
  return result.value;
}

export interface BuildUserOverrides {
  readonly email?: string;
  readonly displayName?: string;
  readonly personName?: { readonly givenName: string; readonly familyName: string } | undefined;
  readonly status?: "pending" | "active" | "suspended";
}

/**
 * Builds a domain-valid `User` aggregate via value-object validation and `User.register`.
 * Defaults produce a unique email per call so tests do not collide on uniqueness constraints.
 */
export function buildUser(overrides: BuildUserOverrides = {}): User {
  const seq = nextSequence();
  const email = unwrapOrThrow(
    Email.create(overrides.email ?? `fixture-user-${seq}@example.com`),
    "Invalid fixture user email",
  );
  const displayName = unwrapOrThrow(
    DisplayName.create(overrides.displayName ?? `Fixture User ${seq}`),
    "Invalid fixture user displayName",
  );
  const personName =
    overrides.personName === undefined
      ? undefined
      : unwrapOrThrow(
          PersonName.create(overrides.personName.givenName, overrides.personName.familyName),
          "Invalid fixture user personName",
        );

  let user = User.register({ email, displayName, personName });
  if (overrides.status === "active") {
    user = unwrapOrThrow(user.activate(), "Failed to activate fixture user");
  } else if (overrides.status === "suspended") {
    const active = unwrapOrThrow(user.activate(), "Failed to activate fixture user");
    user = unwrapOrThrow(active.suspend(), "Failed to suspend fixture user");
  }
  return user;
}

export interface BuildOrganizationOverrides {
  readonly name?: string;
  readonly slug?: string;
  readonly ownerId?: UserId;
}

/**
 * Builds a domain-valid `Organization` aggregate via `Organization.create`.
 */
export function buildOrganization(overrides: BuildOrganizationOverrides = {}): Organization {
  const seq = nextSequence();
  const result = Organization.create({
    name: overrides.name ?? `Fixture Organization ${seq}`,
    slug: overrides.slug ?? `fixture-org-${seq}`,
    ownerId: overrides.ownerId ?? createId<"UserId">(),
  });
  return unwrapOrThrow(result, "Invalid fixture organization");
}
