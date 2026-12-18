import { InMemoryCachePort, Result } from "@verixa/shared-kernel";
import { describe, expect, it } from "vitest";

import { NotificationTemplate } from "../domain/entities/notification-template.js";

import { CachedNotificationTemplateRepository } from "./cached-template-repository.js";
import { InMemoryNotificationTemplateRepository } from "./in-memory-notification-template-repository.js";

function emailTemplate(bodyTemplate: string): NotificationTemplate {
  const result = NotificationTemplate.create({
    key: "credentials.password-reset.email",
    channel: "email",
    subjectTemplate: "Reset your password",
    bodyTemplate,
    requiredPayloadFields: ["resetLink"],
  });
  if (!Result.isOk(result)) throw result.error;
  return result.value;
}

class CountingTemplateRepository extends InMemoryNotificationTemplateRepository {
  findByKeyCalls = 0;
  findAllCalls = 0;

  override findByKey(key: string) {
    this.findByKeyCalls += 1;
    return super.findByKey(key);
  }

  override findAll() {
    this.findAllCalls += 1;
    return super.findAll();
  }
}

describe("CachedNotificationTemplateRepository", () => {
  it("caches template lookups after the first load", async () => {
    const delegate = new CountingTemplateRepository();
    const template = emailTemplate("First body");
    await delegate.save(template);
    const cached = new CachedNotificationTemplateRepository(delegate, new InMemoryCachePort());

    await expect(cached.findByKey(template.key)).resolves.toEqual(template);
    await expect(cached.findByKey(template.key)).resolves.toEqual(template);
    await expect(cached.findAll()).resolves.toEqual([template]);
    await expect(cached.findAll()).resolves.toEqual([template]);

    expect(delegate.findByKeyCalls).toBe(1);
    expect(delegate.findAllCalls).toBe(1);
  });

  it("invalidates the specific template within the same update request", async () => {
    const delegate = new CountingTemplateRepository();
    const original = emailTemplate("Original body");
    await delegate.save(original);
    const cached = new CachedNotificationTemplateRepository(delegate, new InMemoryCachePort());
    await cached.findByKey(original.key);
    await cached.findAll();

    const updated = emailTemplate("Updated body");
    await cached.save(updated);

    const found = await cached.findByKey(original.key);
    expect(found?.bodyTemplate).toBe("Updated body");
    const listed = await cached.findAll();
    expect(listed[0]?.bodyTemplate).toBe("Updated body");
  });

  it("removes cached entries on delete and manual invalidation", async () => {
    const delegate = new CountingTemplateRepository();
    const template = emailTemplate("Body");
    await delegate.save(template);
    const cached = new CachedNotificationTemplateRepository(delegate, new InMemoryCachePort());
    await cached.findByKey(template.key);

    await cached.delete(template.key);
    await expect(cached.findByKey(template.key)).resolves.toBeUndefined();

    await delegate.save(template);
    await cached.findByKey(template.key);
    await cached.invalidate(template.key);
    await expect(cached.findByKey(template.key)).resolves.toEqual(template);
  });
});
