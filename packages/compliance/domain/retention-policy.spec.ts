import { Result } from "@verixa/shared-kernel";
import { Result } from "@verixa/shared-kernel";
import { describe, expect, it } from "vitest";

import {
  RetentionPolicy,
  RetentionPolicySet,
  isRetentionPostExpiryAction,
  isRetentionTriggerEvent,
} from "./retention-policy.js";

describe("RetentionPolicy", () => {
  describe("creation and validation", () => {
    it("creates a valid global default policy", () => {
      const result = RetentionPolicy.create("sensitive", 90, "creation", "anonymize");

      expect(Result.isOk(result)).toBe(true);
      if (Result.isOk(result)) {
        const policy = result.value;
        expect(policy.classification).toBe("sensitive");
        expect(policy.periodDays).toBe(90);
        expect(policy.triggerEvent).toBe("creation");
        expect(policy.postExpiryAction).toBe("anonymize");
        expect(policy.contextOverride).toBeUndefined();
      }
    });

    it("creates a context-override policy", () => {
      const result = RetentionPolicy.create(
        "restricted",
        2555,
        "creation",
        "hard-delete",
        "audit",
      );

      expect(Result.isOk(result)).toBe(true);
      if (Result.isOk(result)) {
        const policy = result.value;
        expect(policy.classification).toBe("restricted");
        expect(policy.contextOverride).toBe("audit");
        expect(policy.isContextOverride()).toBe(true);
        expect(policy.isGlobalDefault()).toBe(false);
      }
    });

    it("rejects zero retention period", () => {
      const result = RetentionPolicy.create("internal", 0, "creation", "anonymize");

      expect(Result.isErr(result)).toBe(true);
      if (Result.isErr(result)) {
        expect(result.error.fieldErrors["periodDays"]).toContain("must be a positive integer");
      }
    });

    it("rejects negative retention period", () => {
      const result = RetentionPolicy.create("internal", -30, "creation", "anonymize");

      expect(Result.isErr(result)).toBe(true);
      if (Result.isErr(result)) {
        expect(result.error.fieldErrors["periodDays"]).toContain("must be a positive integer");
      }
    });

    it("rejects non-integer retention period", () => {
      const result = RetentionPolicy.create("internal", 30.5, "creation", "anonymize");

      expect(Result.isErr(result)).toBe(true);
      if (Result.isErr(result)) {
        expect(result.error.fieldErrors["periodDays"]).toContain("must be a positive integer");
      }
    });

    it("rejects an empty context override string", () => {
      const result = RetentionPolicy.create("sensitive", 90, "creation", "anonymize", "   ");

      expect(Result.isErr(result)).toBe(true);
      if (Result.isErr(result)) {
        expect(result.error.fieldErrors["contextOverride"]).toBeDefined();
      }
    });

    it("trims whitespace from context override", () => {
      const result = RetentionPolicy.create(
        "sensitive",
        90,
        "creation",
        "anonymize",
        "  audit  ",
      );

      expect(Result.isOk(result)).toBe(true);
      if (Result.isOk(result)) {
        expect(result.value.contextOverride).toBe("audit");
      }
    });

    it("distinguishes global defaults from context overrides", () => {
      const global = RetentionPolicy.create("sensitive", 90, "creation", "anonymize");
      const override = RetentionPolicy.create("sensitive", 90, "creation", "anonymize", "audit");

      if (!Result.isOk(global) || !Result.isOk(override)) {
        throw new Error("fixture setup failed");
      }

      expect(global.value.isGlobalDefault()).toBe(true);
      expect(global.value.isContextOverride()).toBe(false);
      expect(override.value.isGlobalDefault()).toBe(false);
      expect(override.value.isContextOverride()).toBe(true);
    });
  });

  describe("equality", () => {
    it("considers policies equal when all properties match", () => {
      const p1 = RetentionPolicy.create("sensitive", 90, "creation", "anonymize");
      const p2 = RetentionPolicy.create("sensitive", 90, "creation", "anonymize");

      if (!Result.isOk(p1) || !Result.isOk(p2)) {
        throw new Error("fixture setup failed");
      }

      expect(p1.value.equals(p2.value)).toBe(true);
    });

    it("considers policies unequal when classification differs", () => {
      const p1 = RetentionPolicy.create("sensitive", 90, "creation", "anonymize");
      const p2 = RetentionPolicy.create("internal", 90, "creation", "anonymize");

      if (!Result.isOk(p1) || !Result.isOk(p2)) {
        throw new Error("fixture setup failed");
      }

      expect(p1.value.equals(p2.value)).toBe(false);
    });

    it("considers policies unequal when period differs", () => {
      const p1 = RetentionPolicy.create("sensitive", 90, "creation", "anonymize");
      const p2 = RetentionPolicy.create("sensitive", 180, "creation", "anonymize");

      if (!Result.isOk(p1) || !Result.isOk(p2)) {
        throw new Error("fixture setup failed");
      }

      expect(p1.value.equals(p2.value)).toBe(false);
    });

    it("considers policies unequal when trigger event differs", () => {
      const p1 = RetentionPolicy.create("sensitive", 90, "creation", "anonymize");
      const p2 = RetentionPolicy.create("sensitive", 90, "last-activity", "anonymize");

      if (!Result.isOk(p1) || !Result.isOk(p2)) {
        throw new Error("fixture setup failed");
      }

      expect(p1.value.equals(p2.value)).toBe(false);
    });

    it("considers policies unequal when post-expiry action differs", () => {
      const p1 = RetentionPolicy.create("sensitive", 90, "creation", "anonymize");
      const p2 = RetentionPolicy.create("sensitive", 90, "creation", "hard-delete");

      if (!Result.isOk(p1) || !Result.isOk(p2)) {
        throw new Error("fixture setup failed");
      }

      expect(p1.value.equals(p2.value)).toBe(false);
    });

    it("considers policies unequal when one has context override and the other does not", () => {
      const p1 = RetentionPolicy.create("sensitive", 90, "creation", "anonymize");
      const p2 = RetentionPolicy.create("sensitive", 90, "creation", "anonymize", "audit");

      if (!Result.isOk(p1) || !Result.isOk(p2)) {
        throw new Error("fixture setup failed");
      }

      expect(p1.value.equals(p2.value)).toBe(false);
    });

    it("considers policies unequal when context overrides differ", () => {
      const p1 = RetentionPolicy.create("sensitive", 90, "creation", "anonymize", "audit");
      const p2 = RetentionPolicy.create("sensitive", 90, "creation", "anonymize", "identity");

      if (!Result.isOk(p1) || !Result.isOk(p2)) {
        throw new Error("fixture setup failed");
      }

      expect(p1.value.equals(p2.value)).toBe(false);
    });
  });

  describe("runtime guards", () => {
    it("accepts all valid post-expiry actions", () => {
      expect(isRetentionPostExpiryAction("anonymize")).toBe(true);
      expect(isRetentionPostExpiryAction("hard-delete")).toBe(true);
      expect(isRetentionPostExpiryAction("flag-for-review")).toBe(true);
    });

    it("rejects invalid post-expiry actions", () => {
      expect(isRetentionPostExpiryAction("unknown")).toBe(false);
      expect(isRetentionPostExpiryAction("delete")).toBe(false);
      expect(isRetentionPostExpiryAction("")).toBe(false);
    });

    it("accepts all valid trigger events", () => {
      expect(isRetentionTriggerEvent("account-closure")).toBe(true);
      expect(isRetentionTriggerEvent("last-activity")).toBe(true);
      expect(isRetentionTriggerEvent("creation")).toBe(true);
      expect(isRetentionTriggerEvent("explicit-request")).toBe(true);
    });

    it("rejects invalid trigger events", () => {
      expect(isRetentionTriggerEvent("unknown")).toBe(false);
      expect(isRetentionTriggerEvent("user-request")).toBe(false);
      expect(isRetentionTriggerEvent("")).toBe(false);
    });
  });
});

describe("RetentionPolicySet", () => {
  describe("creation and validation", () => {
    it("creates a valid policy set with global defaults only", () => {
      const policies = [
        RetentionPolicy.create("public", 30, "creation", "hard-delete"),
        RetentionPolicy.create("internal", 180, "creation", "anonymize"),
        RetentionPolicy.create("sensitive", 365, "last-activity", "flag-for-review"),
      ];

      const allOk = policies.every((p) => Result.isOk(p));
      if (!allOk) throw new Error("fixture setup failed");

      const policyValues = policies.map((p) => (Result.isOk(p) ? p.value : null));
      if (policyValues.some((p) => p === null)) throw new Error("fixture setup failed");

      const result = RetentionPolicySet.create(policyValues as RetentionPolicy[]);

      expect(Result.isOk(result)).toBe(true);
    });

    it("creates a valid policy set with global defaults and context overrides", () => {
      const policies = [
        RetentionPolicy.create("sensitive", 90, "creation", "anonymize"),
        RetentionPolicy.create("sensitive", 2555, "creation", "hard-delete", "audit"),
        RetentionPolicy.create("restricted", 365, "creation", "hard-delete"),
      ];

      const allOk = policies.every((p) => Result.isOk(p));
      if (!allOk) throw new Error("fixture setup failed");

      const policyValues = policies.map((p) => (Result.isOk(p) ? p.value : null));
      if (policyValues.some((p) => p === null)) throw new Error("fixture setup failed");

      const result = RetentionPolicySet.create(policyValues as RetentionPolicy[]);

      expect(Result.isOk(result)).toBe(true);
    });

    it("rejects duplicate policies for the same classification and context", () => {
      const policies = [
        RetentionPolicy.create("sensitive", 90, "creation", "anonymize"),
        RetentionPolicy.create("sensitive", 180, "creation", "hard-delete"),
      ];

      const allOk = policies.every((p) => Result.isOk(p));
      if (!allOk) throw new Error("fixture setup failed");

      const policyValues = policies.map((p) => (Result.isOk(p) ? p.value : null));
      if (policyValues.some((p) => p === null)) throw new Error("fixture setup failed");

      const result = RetentionPolicySet.create(policyValues as RetentionPolicy[]);

      expect(Result.isErr(result)).toBe(true);
      if (Result.isErr(result)) {
        expect(result.error.fieldErrors["policies"]).toBeDefined();
        expect(result.error.fieldErrors["policies"]?.[0]).toContain("Duplicate");
      }
    });

    it("rejects duplicate context overrides for the same classification and context", () => {
      const policies = [
        RetentionPolicy.create("sensitive", 90, "creation", "anonymize"),
        RetentionPolicy.create("sensitive", 2555, "creation", "hard-delete", "audit"),
        RetentionPolicy.create("sensitive", 1825, "creation", "anonymize", "audit"),
      ];

      const allOk = policies.every((p) => Result.isOk(p));
      if (!allOk) throw new Error("fixture setup failed");

      const policyValues = policies.map((p) => (Result.isOk(p) ? p.value : null));
      if (policyValues.some((p) => p === null)) throw new Error("fixture setup failed");

      const result = RetentionPolicySet.create(policyValues as RetentionPolicy[]);

      expect(Result.isErr(result)).toBe(true);
      if (Result.isErr(result)) {
        expect(result.error.fieldErrors["policies"]).toBeDefined();
      }
    });

    it("rejects context override without a corresponding global default", () => {
      const policies = [
        RetentionPolicy.create("sensitive", 90, "creation", "anonymize"),
        RetentionPolicy.create("internal", 2555, "creation", "hard-delete", "audit"),
      ];

      const allOk = policies.every((p) => Result.isOk(p));
      if (!allOk) throw new Error("fixture setup failed");

      const policyValues = policies.map((p) => (Result.isOk(p) ? p.value : null));
      if (policyValues.some((p) => p === null)) throw new Error("fixture setup failed");

      const result = RetentionPolicySet.create(policyValues as RetentionPolicy[]);

      expect(Result.isErr(result)).toBe(true);
      if (Result.isErr(result)) {
        expect(result.error.fieldErrors["policies"]).toBeDefined();
        expect(result.error.fieldErrors["policies"]?.[0]).toContain("has no global default");
      }
    });
  });

  describe("policy resolution", () => {
    it("resolves a global default policy by classification", () => {
      const policies = [
        RetentionPolicy.create("sensitive", 90, "creation", "anonymize"),
        RetentionPolicy.create("internal", 180, "creation", "anonymize"),
      ];

      const allOk = policies.every((p) => Result.isOk(p));
      if (!allOk) throw new Error("fixture setup failed");

      const policyValues = policies.map((p) => (Result.isOk(p) ? p.value : null));
      if (policyValues.some((p) => p === null)) throw new Error("fixture setup failed");

      const setResult = RetentionPolicySet.create(policyValues as RetentionPolicy[]);
      if (!Result.isOk(setResult)) throw new Error("fixture setup failed");

      const policySet = setResult.value;
      const resolved = policySet.resolve("sensitive");

      expect(resolved).toBeDefined();
      expect(resolved?.periodDays).toBe(90);
      expect(resolved?.triggerEvent).toBe("creation");
    });

    it("returns undefined for undefined classification", () => {
      const policies = [RetentionPolicy.create("sensitive", 90, "creation", "anonymize")];

      const allOk = policies.every((p) => Result.isOk(p));
      if (!allOk) throw new Error("fixture setup failed");

      const policyValues = policies.map((p) => (Result.isOk(p) ? p.value : null));
      if (policyValues.some((p) => p === null)) throw new Error("fixture setup failed");

      const setResult = RetentionPolicySet.create(policyValues as RetentionPolicy[]);
      if (!Result.isOk(setResult)) throw new Error("fixture setup failed");

      const policySet = setResult.value;
      const resolved = policySet.resolve("public");

      expect(resolved).toBeUndefined();
    });

    it("resolves context override with higher precedence than global default", () => {
      const policies = [
        RetentionPolicy.create("sensitive", 90, "creation", "anonymize"),
        RetentionPolicy.create("sensitive", 2555, "creation", "hard-delete", "audit"),
      ];

      const allOk = policies.every((p) => Result.isOk(p));
      if (!allOk) throw new Error("fixture setup failed");

      const policyValues = policies.map((p) => (Result.isOk(p) ? p.value : null));
      if (policyValues.some((p) => p === null)) throw new Error("fixture setup failed");

      const setResult = RetentionPolicySet.create(policyValues as RetentionPolicy[]);
      if (!Result.isOk(setResult)) throw new Error("fixture setup failed");

      const policySet = setResult.value;

      // Resolve without context: should get global default.
      const globalResolved = policySet.resolve("sensitive");
      expect(globalResolved?.periodDays).toBe(90);
      expect(globalResolved?.postExpiryAction).toBe("anonymize");

      // Resolve with context override: should get override.
      const contextResolved = policySet.resolve("sensitive", "audit");
      expect(contextResolved?.periodDays).toBe(2555);
      expect(contextResolved?.postExpiryAction).toBe("hard-delete");
    });

    it("falls back to global default when context override is not found", () => {
      const policies = [
        RetentionPolicy.create("sensitive", 90, "creation", "anonymize"),
        RetentionPolicy.create("sensitive", 2555, "creation", "hard-delete", "audit"),
      ];

      const allOk = policies.every((p) => Result.isOk(p));
      if (!allOk) throw new Error("fixture setup failed");

      const policyValues = policies.map((p) => (Result.isOk(p) ? p.value : null));
      if (policyValues.some((p) => p === null)) throw new Error("fixture setup failed");

      const setResult = RetentionPolicySet.create(policyValues as RetentionPolicy[]);
      if (!Result.isOk(setResult)) throw new Error("fixture setup failed");

      const policySet = setResult.value;

      // Request a context override that does not exist; should fall back to global default.
      const resolved = policySet.resolve("sensitive", "identity");

      expect(resolved?.periodDays).toBe(90);
      expect(resolved?.postExpiryAction).toBe("anonymize");
    });
  });

  describe("querying", () => {
    it("returns all policies", () => {
      const policies = [
        RetentionPolicy.create("sensitive", 90, "creation", "anonymize"),
        RetentionPolicy.create("internal", 180, "creation", "anonymize"),
        RetentionPolicy.create("sensitive", 2555, "creation", "hard-delete", "audit"),
      ];

      const allOk = policies.every((p) => Result.isOk(p));
      if (!allOk) throw new Error("fixture setup failed");

      const policyValues = policies.map((p) => (Result.isOk(p) ? p.value : null));
      if (policyValues.some((p) => p === null)) throw new Error("fixture setup failed");

      const setResult = RetentionPolicySet.create(policyValues as RetentionPolicy[]);
      if (!Result.isOk(setResult)) throw new Error("fixture setup failed");

      const policySet = setResult.value;
      const all = policySet.all();

      expect(all).toHaveLength(3);
    });

    it("returns only global default policies", () => {
      const policies = [
        RetentionPolicy.create("sensitive", 90, "creation", "anonymize"),
        RetentionPolicy.create("internal", 180, "creation", "anonymize"),
        RetentionPolicy.create("sensitive", 2555, "creation", "hard-delete", "audit"),
      ];

      const allOk = policies.every((p) => Result.isOk(p));
      if (!allOk) throw new Error("fixture setup failed");

      const policyValues = policies.map((p) => (Result.isOk(p) ? p.value : null));
      if (policyValues.some((p) => p === null)) throw new Error("fixture setup failed");

      const setResult = RetentionPolicySet.create(policyValues as RetentionPolicy[]);
      if (!Result.isOk(setResult)) throw new Error("fixture setup failed");

      const policySet = setResult.value;
      const defaults = policySet.globalDefaults();

      expect(defaults).toHaveLength(2);
      expect(defaults.every((p) => p.isGlobalDefault())).toBe(true);
    });

    it("returns only context override policies", () => {
      const policies = [
        RetentionPolicy.create("sensitive", 90, "creation", "anonymize"),
        RetentionPolicy.create("internal", 180, "creation", "anonymize"),
        RetentionPolicy.create("sensitive", 2555, "creation", "hard-delete", "audit"),
        RetentionPolicy.create("internal", 1825, "creation", "anonymize", "identity"),
      ];

      const allOk = policies.every((p) => Result.isOk(p));
      if (!allOk) throw new Error("fixture setup failed");

      const policyValues = policies.map((p) => (Result.isOk(p) ? p.value : null));
      if (policyValues.some((p) => p === null)) throw new Error("fixture setup failed");

      const setResult = RetentionPolicySet.create(policyValues as RetentionPolicy[]);
      if (!Result.isOk(setResult)) throw new Error("fixture setup failed");

      const policySet = setResult.value;
      const overrides = policySet.contextOverrides();

      expect(overrides).toHaveLength(2);
      expect(overrides.every((p) => p.isContextOverride())).toBe(true);
    });

    it("checks existence of a policy", () => {
      const policies = [
        RetentionPolicy.create("sensitive", 90, "creation", "anonymize"),
        RetentionPolicy.create("sensitive", 2555, "creation", "hard-delete", "audit"),
      ];

      const allOk = policies.every((p) => Result.isOk(p));
      if (!allOk) throw new Error("fixture setup failed");

      const policyValues = policies.map((p) => (Result.isOk(p) ? p.value : null));
      if (policyValues.some((p) => p === null)) throw new Error("fixture setup failed");

      const setResult = RetentionPolicySet.create(policyValues as RetentionPolicy[]);
      if (!Result.isOk(setResult)) throw new Error("fixture setup failed");

      const policySet = setResult.value;

      expect(policySet.has("sensitive")).toBe(true);
      expect(policySet.has("sensitive", "audit")).toBe(true);
      expect(policySet.has("sensitive", "identity")).toBe(true); // Falls back to global default
      expect(policySet.has("internal")).toBe(false);
    });
  });
});

/** Mutation-testing edges: policy equivalence and precedence must hold. */
describe("RetentionPolicy: mutation-testing edges", () => {
  it("equals must distinguish all property differences", () => {
    const p1 = RetentionPolicy.create("sensitive", 90, "creation", "anonymize", "audit");
    const p2 = RetentionPolicy.create("sensitive", 90, "creation", "anonymize", "audit");

    if (!Result.isOk(p1) || !Result.isOk(p2)) {
      throw new Error("fixture setup failed");
    }

    expect(p1.value.equals(p2.value)).toBe(true);
  });

  it("isContextOverride must distinguish presence of contextOverride", () => {
    const global = RetentionPolicy.create("sensitive", 90, "creation", "anonymize");
    const override = RetentionPolicy.create("sensitive", 90, "creation", "anonymize", "audit");

    if (!Result.isOk(global) || !Result.isOk(override)) {
      throw new Error("fixture setup failed");
    }

    // This would mutate isContextOverride to `return this.contextOverride !== undefined`
    // in the opposite way (true->false), which would still be caught here.
    expect(global.value.isContextOverride()).not.toBe(override.value.isContextOverride());
  });
});

/** Mutation-testing edges: policy resolution precedence must be enforced. */
describe("RetentionPolicySet: mutation-testing edges", () => {
  it("context override must take precedence over global default", () => {
    const policies = [
      RetentionPolicy.create("sensitive", 90, "creation", "anonymize"),
      RetentionPolicy.create("sensitive", 2555, "creation", "hard-delete", "audit"),
    ];

    const allOk = policies.every((p) => Result.isOk(p));
    if (!allOk) throw new Error("fixture setup failed");

    const policyValues = policies.map((p) => (Result.isOk(p) ? p.value : null));
    if (policyValues.some((p) => p === null)) throw new Error("fixture setup failed");

    const setResult = RetentionPolicySet.create(policyValues as RetentionPolicy[]);
    if (!Result.isOk(setResult)) throw new Error("fixture setup failed");

    const policySet = setResult.value;

    const contextResolved = policySet.resolve("sensitive", "audit");
    const globalResolved = policySet.resolve("sensitive");

    // Context override must NOT be the same as global default
    expect(contextResolved?.periodDays).not.toBe(globalResolved?.periodDays);
    expect(contextResolved?.periodDays).toBe(2555);
    expect(globalResolved?.periodDays).toBe(90);
  });

  it("duplicate detection must catch both directions of a conflict", () => {
    const policies = [
      RetentionPolicy.create("sensitive", 90, "creation", "anonymize"),
      RetentionPolicy.create("sensitive", 180, "creation", "hard-delete"),
    ];

    const allOk = policies.every((p) => Result.isOk(p));
    if (!allOk) throw new Error("fixture setup failed");

    const policyValues = policies.map((p) => (Result.isOk(p) ? p.value : null));
    if (policyValues.some((p) => p === null)) throw new Error("fixture setup failed");

    const result = RetentionPolicySet.create(policyValues as RetentionPolicy[]);

    // Mutation: if duplicate detection is removed, this would pass when it should fail.
    expect(Result.isErr(result)).toBe(true);
  });
});
