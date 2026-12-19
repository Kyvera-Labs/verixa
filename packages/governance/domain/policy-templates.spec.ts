import { Result } from "@verixa/shared-kernel";
import { describe, expect, it } from "vitest";

import {
  POLICY_TEMPLATES,
  getPolicyTemplate,
  instantiatePolicyTemplate,
  listPolicyTemplates,
} from "./policy-templates.js";
import type { OrganizationId } from "./policy.js";

const org = "org_1" as OrganizationId;

describe("policy templates", () => {
  it("every built-in template instantiates a valid draft policy", () => {
    expect(POLICY_TEMPLATES.length).toBeGreaterThan(0);
    for (const template of POLICY_TEMPLATES) {
      const result = instantiatePolicyTemplate({ templateId: template.id, organizationId: org });
      expect(Result.isOk(result)).toBe(true);
      if (Result.isOk(result)) {
        expect(result.value.policy.status).toBe("draft");
        expect(result.value.policy.organizationId).toBe(org);
        expect(result.value.policy.ruleset).toEqual(template.ruleset);
        expect(result.value.template.version).toBe(template.version);
      }
    }
  });

  it("catalog copies cannot mutate the built-in templates", () => {
    const listed = listPolicyTemplates();
    (listed[0]?.ruleset as Record<string, unknown>)["effect"] = "allow";
    expect(POLICY_TEMPLATES[0]?.ruleset["effect"]).toBe("deny");
    expect(getPolicyTemplate("nope")).toBeUndefined();
  });

  it("rejects unknown templates and blank names like hand-authored policies", () => {
    const unknown = instantiatePolicyTemplate({ templateId: "nope", organizationId: org });
    expect(Result.isErr(unknown)).toBe(true);
    const blank = instantiatePolicyTemplate({
      templateId: POLICY_TEMPLATES[0]?.id ?? "",
      organizationId: org,
      name: "   ",
    });
    expect(Result.isErr(blank)).toBe(true);
  });
});
