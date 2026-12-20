import { describe, expect, it } from "vitest";

import {
  buildOrganization,
  buildRole,
  buildUser,
  buildVerificationRequest,
} from "../../packages/dev-tooling/fixtures/index.js";

describe("packages/dev-tooling/fixtures", () => {
  it("builds domain-valid identity entities with unique defaults", () => {
    const first = buildUser();
    const second = buildUser();
    const org = buildOrganization({ ownerId: first.id });

    expect(first.id).not.toBe(second.id);
    expect(first.email.value).not.toBe(second.email.value);
    expect(first.status).toBe("pending");
    expect(org.ownerId).toBe(first.id);
    expect(org.status).toBe("active");
  });

  it("composes overrides without breaking domain invariants", () => {
    const activeUser = buildUser({
      email: "Alice@Example.com",
      displayName: "Alice",
      personName: { givenName: "Alice", familyName: "Ng" },
      status: "active",
    });
    const role = buildRole({
      name: "auditor",
      permissions: ["audit:read", "users:read"],
    });
    const request = buildVerificationRequest({ type: "address" });

    expect(activeUser.email.value).toBe("alice@example.com");
    expect(activeUser.status).toBe("active");
    expect(activeUser.personName?.givenName).toBe("Alice");
    expect(activeUser.personName?.familyName).toBe("Ng");
    expect(role.name).toBe("auditor");
    expect(role.hasPermission("audit:read")).toBe(true);
    expect(request.type.value).toBe("address");
    expect(request.status.value).toBe("pending_evidence");
  });

  it("rejects invalid overrides instead of returning invalid entities", () => {
    expect(() => buildUser({ email: "not-an-email" })).toThrow();
    expect(() => buildOrganization({ slug: "INVALID SLUG!" })).toThrow();
    expect(() => buildRole({ name: "   " })).toThrow();
  });
});
