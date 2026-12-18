import {
  ApprovalChain,
  ComplianceCase,
  type ApprovalDecision,
  type ComplianceCaseFilter,
  type ComplianceCaseId,
  type ComplianceCaseRepository,
  type StateHistoryEntry,
  type WorkflowType,
} from "@verixa/governance";
import { ConflictError, Result } from "@verixa/shared-kernel";
import type { Redis } from "ioredis";

export interface RedisComplianceCaseRepositoryOptions {
  readonly keyPrefix?: string | undefined;
  readonly organizationIndexPrefix?: string | undefined;
}

const DEFAULT_KEY_PREFIX = "governance:compliance-case:";
const DEFAULT_ORGANIZATION_INDEX_PREFIX = "governance:compliance-cases:org:";

const SAVE_CASE_LUA = `
local existing = redis.call("GET", KEYS[1])
local expected_version = tonumber(ARGV[1])
local organization_id = ARGV[2]
local payload = ARGV[3]
local created_at_ms = tonumber(ARGV[4])
local case_id = ARGV[5]

if not existing then
  if expected_version ~= 0 then
    return 0
  end
  redis.call("SET", KEYS[1], payload)
  redis.call("ZADD", KEYS[2], created_at_ms, case_id)
  return 1
end

local decoded_ok, current = pcall(cjson.decode, existing)
if not decoded_ok or type(current) ~= "table" then
  return 0
end
if tonumber(current.version) ~= expected_version or current.organizationId ~= organization_id then
  return 0
end

redis.call("SET", KEYS[1], payload)
return 1
`;

interface StoredApprovalRecord {
  readonly role: string;
  readonly approverId: string;
  readonly decision: ApprovalDecision;
  readonly decidedAt: string;
  readonly comment?: string | undefined;
}

interface StoredStateHistoryEntry {
  readonly fromState: string | null;
  readonly toState: string;
  readonly event: string;
  readonly actorId: string;
  readonly occurredAt: string;
}

interface StoredComplianceCase {
  readonly id: string;
  readonly organizationId: string;
  readonly workflowType: WorkflowType;
  readonly title: string;
  readonly state: string;
  readonly assigneeId: string | null;
  readonly requiredRoles: readonly string[];
  readonly approvalRecords: readonly StoredApprovalRecord[];
  readonly history: readonly StoredStateHistoryEntry[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly version: number;
}

function serialize(complianceCase: ComplianceCase): string {
  const stored: StoredComplianceCase = {
    id: complianceCase.id,
    organizationId: complianceCase.organizationId,
    workflowType: complianceCase.workflowType,
    title: complianceCase.title,
    state: complianceCase.state,
    assigneeId: complianceCase.assigneeId,
    requiredRoles: [...complianceCase.approvalChain.requiredRoles],
    approvalRecords: complianceCase.approvalChain.records.map((record) => ({
      role: record.role,
      approverId: record.approverId,
      decision: record.decision,
      decidedAt: record.decidedAt.toISOString(),
      ...(record.comment === undefined ? {} : { comment: record.comment }),
    })),
    history: complianceCase.history.map((entry) => ({
      fromState: entry.fromState,
      toState: entry.toState,
      event: entry.event,
      actorId: entry.actorId,
      occurredAt: entry.occurredAt.toISOString(),
    })),
    createdAt: complianceCase.createdAt.toISOString(),
    updatedAt: complianceCase.updatedAt.toISOString(),
    version: complianceCase.version,
  };
  return JSON.stringify(stored);
}

/** Shape check without narrowing: `Array.isArray` would widen the typed arrays to `any[]`. */
function isList(value: unknown): boolean {
  return Array.isArray(value);
}

function deserialize(raw: string | null): ComplianceCase | null {
  if (raw === null) return null;

  try {
    const stored = JSON.parse(raw) as StoredComplianceCase;
    if (
      typeof stored.id !== "string" ||
      typeof stored.organizationId !== "string" ||
      typeof stored.workflowType !== "string" ||
      typeof stored.title !== "string" ||
      typeof stored.state !== "string" ||
      !isList(stored.requiredRoles) ||
      !isList(stored.approvalRecords) ||
      !isList(stored.history) ||
      typeof stored.createdAt !== "string" ||
      typeof stored.updatedAt !== "string" ||
      typeof stored.version !== "number"
    ) {
      return null;
    }

    const approvalChain = ApprovalChain.reconstitute(
      stored.requiredRoles,
      stored.approvalRecords.map((record) => ({
        role: record.role,
        approverId: record.approverId,
        decision: record.decision,
        decidedAt: new Date(record.decidedAt),
        ...(record.comment === undefined ? {} : { comment: record.comment }),
      })),
    );
    const history: StateHistoryEntry[] = stored.history.map((entry) => ({
      fromState: entry.fromState,
      toState: entry.toState,
      event: entry.event,
      actorId: entry.actorId,
      occurredAt: new Date(entry.occurredAt),
    }));

    return ComplianceCase.reconstitute({
      id: stored.id as ComplianceCaseId,
      organizationId: stored.organizationId,
      workflowType: stored.workflowType,
      title: stored.title,
      state: stored.state,
      assigneeId: stored.assigneeId,
      approvalChain,
      history,
      createdAt: new Date(stored.createdAt),
      updatedAt: new Date(stored.updatedAt),
      version: stored.version,
    });
  } catch {
    return null;
  }
}

/**
 * Redis-backed compliance case store with the same optimistic-concurrency contract as the
 * in-memory repository. The Lua script performs the version comparison and write atomically, so
 * two API instances cannot both accept an approval based on the same stale version.
 */
export class RedisComplianceCaseRepository implements ComplianceCaseRepository {
  private readonly keyPrefix: string;
  private readonly organizationIndexPrefix: string;

  constructor(
    private readonly redis: Redis,
    options: RedisComplianceCaseRepositoryOptions = {},
  ) {
    this.keyPrefix = options.keyPrefix ?? DEFAULT_KEY_PREFIX;
    this.organizationIndexPrefix =
      options.organizationIndexPrefix ?? DEFAULT_ORGANIZATION_INDEX_PREFIX;
  }

  async save(complianceCase: ComplianceCase): Promise<Result<void, ConflictError>> {
    const saved = await this.redis.eval(
      SAVE_CASE_LUA,
      2,
      this.caseKey(complianceCase.id),
      this.organizationIndexKey(complianceCase.organizationId),
      String(complianceCase.version - 1),
      complianceCase.organizationId,
      serialize(complianceCase),
      String(complianceCase.createdAt.getTime()),
      complianceCase.id,
    );

    if (Number(saved) === 1) {
      return Result.ok(undefined);
    }
    return Result.err(new ConflictError("The case was modified concurrently; reload and retry."));
  }

  async findById(
    organizationId: string,
    id: ComplianceCaseId,
  ): Promise<ComplianceCase | undefined> {
    const complianceCase = deserialize(await this.redis.get(this.caseKey(id)));
    return complianceCase?.organizationId === organizationId ? complianceCase : undefined;
  }

  async list(
    organizationId: string,
    filter: ComplianceCaseFilter,
  ): Promise<readonly ComplianceCase[]> {
    const ids = await this.redis.zrange(this.organizationIndexKey(organizationId), 0, "-1");
    if (ids.length === 0) return [];

    const rows = await this.redis.mget(ids.map((id) => this.caseKey(id)));
    return rows
      .map(deserialize)
      .filter((complianceCase): complianceCase is ComplianceCase => complianceCase !== null)
      .filter((complianceCase) => complianceCase.organizationId === organizationId)
      .filter(
        (complianceCase) => filter.state === undefined || complianceCase.state === filter.state,
      )
      .filter(
        (complianceCase) =>
          filter.workflowType === undefined || complianceCase.workflowType === filter.workflowType,
      )
      .filter(
        (complianceCase) =>
          filter.assigneeId === undefined || complianceCase.assigneeId === filter.assigneeId,
      );
  }

  private caseKey(id: string): string {
    return `${this.keyPrefix}${id}`;
  }

  private organizationIndexKey(organizationId: string): string {
    return `${this.organizationIndexPrefix}${organizationId}`;
  }
}
