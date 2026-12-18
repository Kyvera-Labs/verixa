import { asId, Result } from "@verixa/shared-kernel";
import { describe, expect, it } from "vitest";

import { Policy } from "../../domain/entities/policy.js";
import { Role } from "../../domain/entities/role.js";
import { UserRoleAssignment } from "../../domain/entities/user-role-assignment.js";
import { Condition } from "../../domain/value-objects/condition.js";
import { Rule } from "../../domain/value-objects/rule.js";
import { InMemoryPolicyRepository } from "../../infrastructure/fakes/in-memory-policy-repository.js";
import { InMemoryRoleRepository } from "../../infrastructure/fakes/in-memory-role-repository.js";
import { InMemoryUserRoleAssignmentRepository } from "../../infrastructure/fakes/in-memory-user-role-assignment-repository.js";
import type { AuthorizationDecisionCacheInvalidator } from "../ports/authorization-decision-cache-invalidator.js";

import { RevokePermissionFromRole } from "./revoke-permission-from-role.js";
import { RevokeRoleFromUser } from "./revoke-role-from-user.js";

function spyInvalidator(): AuthorizationDecisionCacheInvalidator & { calls: number } {
  return {
    calls: 0,
    invalidatePermissionDecisions() {
      this.calls += 1;
      return Promise.resolve();
    },
  };
}

describe("permission cache invalidation hooks", () => {
  it("invalidates synchronously when a permission is revoked from a role", async () => {
    const roles = new InMemoryRoleRepository();
    const created = Role.create({ name: "editor", permissions: ["documents:write"] });
    if (!Result.isOk(created)) throw created.error;
    await roles.save(created.value);
    const invalidator = spyInvalidator();
    const useCase = new RevokePermissionFromRole(roles, invalidator);

    const result = await useCase.execute({
      roleId: created.value.id,
      permission: "documents:write",
    });

    expect(Result.isOk(result)).toBe(true);
    expect(invalidator.calls).toBe(1);
  });

  it("invalidates synchronously when a role assignment is revoked", async () => {
    const assignments = new InMemoryUserRoleAssignmentRepository();
    const created = Role.create({ name: "viewer", permissions: ["documents:read"] });
    if (!Result.isOk(created)) throw created.error;
    const roles = new InMemoryRoleRepository();
    await roles.save(created.value);
    const assignment = UserRoleAssignment.create({
      userId: asId<"UserId">("usr_1"),
      roleId: created.value.id,
      orgId: asId<"OrganizationId">("org_1"),
      assignedBy: asId<"UserId">("usr_admin"),
    });
    if (!Result.isOk(assignment)) throw assignment.error;
    await assignments.save(assignment.value);
    const invalidator = spyInvalidator();
    const useCase = new RevokeRoleFromUser(assignments, invalidator);

    const result = await useCase.execute({ assignmentId: assignment.value.id });

    expect(Result.isOk(result)).toBe(true);
    expect(invalidator.calls).toBe(1);
  });

  it("invalidates cached decisions when a policy version is saved", async () => {
    const invalidator = spyInvalidator();
    const policies = new InMemoryPolicyRepository(invalidator);
    const created = Policy.create({
      name: "document readers",
      target: { resourceType: "document", actions: ["read"] },
      rules: [Rule.create({ effect: "PERMIT", condition: Condition.always() })],
      dslSource: "permit if always",
    });
    if (created.kind === "err") throw created.error;

    await policies.save(created.value);

    expect(invalidator.calls).toBe(1);
  });
});
