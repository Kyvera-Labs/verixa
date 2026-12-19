import { Role } from "@verixa/authorization";
import { Result } from "@verixa/shared-kernel";

let roleSequence = 0;

export interface BuildRoleOverrides {
  readonly name?: string;
  readonly description?: string | undefined;
  readonly isSystemRole?: boolean;
  readonly permissions?: readonly string[];
}

/**
 * Builds a domain-valid `Role` aggregate via `Role.create`.
 */
export function buildRole(overrides: BuildRoleOverrides = {}): Role {
  roleSequence += 1;
  const result = Role.create({
    name: overrides.name ?? `fixture-role-${roleSequence}`,
    description: overrides.description,
    isSystemRole: overrides.isSystemRole ?? false,
    permissions: overrides.permissions ?? ["users:read"],
  });
  if (Result.isErr(result)) {
    throw new Error(`Invalid fixture role: ${result.error.message}`);
  }
  return result.value;
}
