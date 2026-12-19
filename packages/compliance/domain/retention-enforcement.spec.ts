import { describe, expect, it } from "vitest";

import {
  isRetentionEnforcementAction,
  isRetentionEnforcementTrigger,
  RETENTION_ENFORCEMENT_ACTIONS,
  RETENTION_ENFORCEMENT_TRIGGERS,
} from "./retention-enforcement.js";

describe("retention enforcement vocabulary", () => {
  it("accepts every declared post-expiry action and trigger", () => {
    for (const action of RETENTION_ENFORCEMENT_ACTIONS) {
      expect(isRetentionEnforcementAction(action)).toBe(true);
    }
    for (const trigger of RETENTION_ENFORCEMENT_TRIGGERS) {
      expect(isRetentionEnforcementTrigger(trigger)).toBe(true);
    }
  });

  it("rejects unknown actions and triggers", () => {
    for (const value of ["delete", "archive", "", null, undefined, 1]) {
      expect(isRetentionEnforcementAction(value)).toBe(false);
      expect(isRetentionEnforcementTrigger(value)).toBe(false);
    }
  });
});
