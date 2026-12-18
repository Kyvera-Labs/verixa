import { createHash } from "node:crypto";

import {
  DEFAULT_CACHE_TTLS_SECONDS,
  formatCacheKey,
  Result,
  type CachePort,
} from "@verixa/shared-kernel";

import type { NotificationTemplateRepository } from "../application/ports/notification-template-repository.js";
import {
  NotificationTemplate,
  type NotificationTemplateDefinition,
} from "../domain/entities/notification-template.js";

export type CachedTemplateRepositoryOperation = "get" | "set" | "invalidate";

export interface CachedTemplateRepositoryOptions {
  /** Template definitions are reference data and change only through admin actions. */
  readonly ttlSeconds?: number;
  readonly onCacheError?: (operation: CachedTemplateRepositoryOperation, error: unknown) => void;
}

const TEMPLATE_NAMESPACE_PATTERN = "cache:notifications:template:*";
const TEMPLATE_LIST_KEY = formatCacheKey("notifications", "template", "all");

type CachedTemplateLookup =
  | { readonly found: true; readonly definition: NotificationTemplateDefinition }
  | { readonly found: false };

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function templateKey(key: string): string {
  return formatCacheKey("notifications", "template", `key-${digest(key)}`);
}

function toDefinition(template: NotificationTemplate): NotificationTemplateDefinition {
  if (template.channel === "email") {
    return {
      key: template.key,
      channel: "email",
      subjectTemplate: template.subjectTemplate ?? "",
      bodyTemplate: template.bodyTemplate,
      requiredPayloadFields: [...template.requiredPayloadFields],
    };
  }
  return {
    key: template.key,
    channel: template.channel,
    bodyTemplate: template.bodyTemplate,
    requiredPayloadFields: [...template.requiredPayloadFields],
  };
}

function fromLookup(value: unknown): NotificationTemplate | null | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as Record<string, unknown>;
  if (candidate["found"] === false) return null;
  if (candidate["found"] !== true) return undefined;
  const definition = candidate["definition"];
  if (typeof definition !== "object" || definition === null) return undefined;
  const result = NotificationTemplate.create(definition as NotificationTemplateDefinition);
  return Result.isOk(result) ? result.value : undefined;
}

function fromList(value: unknown): NotificationTemplate[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const templates: NotificationTemplate[] = [];
  for (const definition of value) {
    if (typeof definition !== "object" || definition === null) return undefined;
    const result = NotificationTemplate.create(definition as NotificationTemplateDefinition);
    if (!Result.isOk(result)) return undefined;
    templates.push(result.value);
  }
  return templates;
}

/**
 * Long-TTL cache-aside decorator for notification templates.
 *
 * Reads cache the rendered definition shape rather than the class instance because a JSON cache
 * round trip loses prototypes. Every `save` and `delete` invalidates the exact key and the list
 * entry before returning; `invalidate` is the explicit hook for admin mutation use cases that need
 * to evict a key without writing first.
 */
export class CachedNotificationTemplateRepository implements NotificationTemplateRepository {
  private readonly ttlSeconds: number;
  private readonly onCacheError: CachedTemplateRepositoryOptions["onCacheError"];

  constructor(
    private readonly delegate: NotificationTemplateRepository,
    private readonly cache: CachePort,
    options: CachedTemplateRepositoryOptions = {},
  ) {
    this.ttlSeconds = options.ttlSeconds ?? DEFAULT_CACHE_TTLS_SECONDS.referenceData;
    this.onCacheError = options.onCacheError;
  }

  async findByKey(key: string): Promise<NotificationTemplate | undefined> {
    const cacheKey = templateKey(key);
    try {
      const cached = await this.cache.get<unknown>(cacheKey);
      const decoded = fromLookup(cached);
      if (decoded === null) return undefined;
      if (decoded !== undefined) return decoded;
    } catch (error) {
      this.report("get", error);
    }

    const template = await this.delegate.findByKey(key);
    try {
      const lookup: CachedTemplateLookup =
        template === undefined
          ? { found: false }
          : { found: true, definition: toDefinition(template) };
      await this.cache.set(cacheKey, lookup, this.ttlSeconds);
    } catch (error) {
      this.report("set", error);
    }
    return template;
  }

  async findAll(): Promise<NotificationTemplate[]> {
    try {
      const cached = fromList(await this.cache.get<unknown>(TEMPLATE_LIST_KEY));
      if (cached !== undefined) return cached;
    } catch (error) {
      this.report("get", error);
    }

    const templates = await this.delegate.findAll();
    try {
      await this.cache.set(
        TEMPLATE_LIST_KEY,
        templates.map((template) => toDefinition(template)),
        this.ttlSeconds,
      );
    } catch (error) {
      this.report("set", error);
    }
    return templates;
  }

  async save(template: NotificationTemplate): Promise<void> {
    await this.delegate.save(template);
    await this.invalidateKeys([templateKey(template.key), TEMPLATE_LIST_KEY]);
  }

  async delete(key: string): Promise<void> {
    await this.delegate.delete(key);
    await this.invalidateKeys([templateKey(key), TEMPLATE_LIST_KEY]);
  }

  /** Explicit manual invalidation hook for admin use cases. */
  async invalidate(key: string): Promise<void> {
    await this.invalidateKeys([templateKey(key), TEMPLATE_LIST_KEY]);
  }

  async invalidateAll(): Promise<void> {
    try {
      await this.cache.invalidatePattern(TEMPLATE_NAMESPACE_PATTERN);
    } catch (error) {
      this.report("invalidate", error);
      throw error;
    }
  }

  private async invalidateKeys(keys: readonly string[]): Promise<void> {
    try {
      await Promise.all(keys.map((key) => this.cache.del(key)));
    } catch (error) {
      this.report("invalidate", error);
      throw error;
    }
  }

  private report(operation: CachedTemplateRepositoryOperation, error: unknown): void {
    this.onCacheError?.(operation, error);
  }
}
