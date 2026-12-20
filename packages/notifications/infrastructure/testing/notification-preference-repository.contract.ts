import { beforeEach, describe, expect, it } from "vitest";

import type { NotificationPreferenceRepository } from "../../application/ports/notification-preference-repository.js";
import { DEFAULT_CATEGORY_PREFERENCES } from "../../domain/entities/notification-preference.js";

export function notificationPreferenceRepositoryContract(
  label: string,
  factory: () => NotificationPreferenceRepository | Promise<NotificationPreferenceRepository>,
): void {
  describe(`${label} contract`, () => {
    let repo: NotificationPreferenceRepository;

    beforeEach(async () => {
      repo = await factory();
    });

    it("resolves absent rows to documented per-category defaults", async () => {
      const effective = await repo.getEffectivePreferences("user-1");
      const marketingEmail = effective.find(
        (p) => p.category === "marketing" && p.channel === "email",
      );
      const securityEmail = effective.find(
        (p) => p.category === "security" && p.channel === "email",
      );
      expect(marketingEmail?.enabled).toBe(DEFAULT_CATEGORY_PREFERENCES.marketing.email);
      expect(securityEmail?.enabled).toBe(DEFAULT_CATEGORY_PREFERENCES.security.email);
    });

    it("upserts preferences idempotently and reflects overrides", async () => {
      const userId = "user-2";
      await repo.upsert({ userId, category: "marketing", channel: "email", enabled: true });
      await repo.upsert({ userId, category: "marketing", channel: "email", enabled: true });
      await repo.upsert({ userId, category: "marketing", channel: "email", enabled: false });

      const stored = await repo.findByUser(userId);
      const matching = stored.filter((p) => p.category === "marketing" && p.channel === "email");
      expect(matching).toHaveLength(1);
      expect(matching[0]?.enabled).toBe(false);

      const effective = await repo.getEffectivePreferences(userId);
      expect(
        effective.find((p) => p.category === "marketing" && p.channel === "email")?.enabled,
      ).toBe(false);
    });
  });
}
